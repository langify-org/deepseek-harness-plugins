// What the scribe reads of a conversation: the people's words, what other agents
// sent back, and the work in between, with tool traffic cut short, and before it
// what was said earlier, as context. Context the harness injected (instruction
// files, skills, notices) is left out of both: it is not something that happened.
// That memory brought up a hunch is, and what came of it: it is kept by name.
import type { ContentBlock, MessageSource } from '@deepseek-ai/dsh-llm'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { HUNCHES } from './hunch.ts'

/** How much of each tool call and result the transcript keeps. */
export interface TranscriptLimits {
  /** Characters of a tool call's arguments. */
  readonly toolArguments: number
  /** Characters of a tool result. */
  readonly toolResult: number
}

/** User-role messages that someone asked for, by their source kind, and how each is headed. */
const PROMPTS: Readonly<Record<string, string>> = {
  user: 'User',
  schedule: 'Scheduled instruction',
}

/**
 * How a user-role message is headed, or undefined when it is injected context.
 * What a subagent sent back is kept whole, with the session it came from: its
 * findings reach the conversation only this way, and its own log is not read.
 */
function heading(source: MessageSource): string | undefined {
  switch (source.kind) {
    case 'subagent-settled':
      return `Subagent result (${source.senderSessionId})`
    case 'agent-message':
      return `Agent message (${source.senderSessionId})`
    default:
      return PROMPTS[source.kind]
  }
}

/**
 * The first event the scribe has not read, up to `to`: the one after `read`, the
 * last event it was given or, until its first reading succeeds, the one before
 * where that reading starts. A conversation it has never been given starts at the
 * turn that just ended: what came before is from before the plugin was there.
 * Given `since`, it starts instead at the first turn that started then or later:
 * the plugin was there, but not running.
 */
export function unreadFrom(
  events: readonly Pick<SessionEvent, 'seq' | 'type' | 'time'>[],
  read: number | undefined,
  to: number,
  since?: number,
): number {
  if (read !== undefined) return read + 1
  let from = 0
  for (const event of events) {
    if (event.seq > to) break
    if (event.type !== 'turn/start') continue
    from = event.seq
    if (since !== undefined && event.time >= since) break
  }
  return from
}

/** The last turn that ended at `since` or later, when it is past `read`, the last event read. */
export function endedUnread(
  events: readonly Pick<SessionEvent, 'seq' | 'type' | 'time'>[],
  read: number | undefined,
  since: number,
): number | undefined {
  const end = events.findLast((event) => event.type === 'turn/end')
  if (end === undefined || end.time < since) return undefined
  return read !== undefined && read >= end.seq ? undefined : end.seq
}

/** The events as text, oldest first; empty when nothing in them is worth reading. */
export function renderTranscript(
  events: readonly SessionEvent[],
  limits: TranscriptLimits,
): string {
  return parts(events, limits).join('\n\n')
}

/**
 * What was said in the events, without the tool traffic: the newest of it that
 * fits in `limit` characters, saying so when older parts were left out. Empty
 * when nothing was said.
 */
export function renderContext(events: readonly SessionEvent[], limit: number): string {
  const all = parts(events, undefined)
  const kept: string[] = []
  let length = 0
  for (const part of all.toReversed()) {
    // The newest part alone may be longer than the limit: keep its end.
    const text = kept.length === 0 && part.length > limit ? `…${part.slice(-limit)}` : part
    if (length + text.length > limit && kept.length > 0) break
    kept.unshift(text)
    length += text.length + 2
  }
  if (kept.length === 0) return ''
  return [...(kept.length < all.length ? ['(Earlier parts are left out.)'] : []), ...kept].join(
    '\n\n',
  )
}

/** The events' parts, oldest first. Without `limits`, tool calls and results are left out. */
function parts(events: readonly SessionEvent[], limits: TranscriptLimits | undefined): string[] {
  const rendered: string[] = []
  for (const event of events) {
    switch (event.type) {
      case 'user/message': {
        const { source } = event.data
        if (source.kind === 'langify-memory-hunch') {
          // Which hunches memory brought up, not what they say: what came of it is what the
          // night needs, to keep the hunches that fit and narrow the ones that did not.
          const files =
            source.files ??
            blocksText(event.data.content).match(new RegExp(`${HUNCHES}/[^\\s)]+\\.md`, 'g')) ??
            []
          if (files.length > 0)
            rendered.push(`### Memory brought up\n${[...new Set(files)].join(', ')}`)
          break
        }
        const head = heading(event.data.source)
        if (head === undefined) break
        const text = blocksText(event.data.content)
        if (text !== '') rendered.push(`### ${head}\n${text}`)
        break
      }
      case 'assistant/message': {
        const lines: string[] = []
        for (const block of event.data.message.content) {
          if (block.type === 'text' && block.text.trim() !== '') lines.push(block.text.trim())
          if (block.type === 'tool-call' && limits !== undefined)
            lines.push(`- tool call: ${block.name} ${cut(block.arguments, limits.toolArguments)}`)
        }
        if (lines.length > 0) rendered.push(`### Assistant\n${lines.join('\n')}`)
        break
      }
      case 'tool/result': {
        if (limits === undefined) break
        const { message } = event.data
        const label = message.isError === true ? 'tool error' : 'tool result'
        rendered.push(`- ${label}: ${cut(blocksText(message.content), limits.toolResult)}`)
        break
      }
      case 'turn/end': {
        const { kind } = event.data.reason
        if (kind !== 'completed') rendered.push(`(The turn ended: ${kind}.)`)
        break
      }
      default:
        break
    }
  }
  return rendered
}

/** The readable text of message content; attachments are named, not included. */
function blocksText(content: readonly ContentBlock[]): string {
  const texts: string[] = []
  for (const block of content) {
    if (block.type === 'text') texts.push(block.text)
    else if (block.type === 'image') texts.push('[image]')
    else if (block.type === 'file') texts.push(`[file: ${block.attachment.name}]`)
  }
  return texts.join('\n').trim()
}

/** `text` on one line, at most `limit` characters of it. */
function cut(text: string, limit: number): string {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length <= limit ? line : `${line.slice(0, limit)}… (${line.length} chars)`
}
