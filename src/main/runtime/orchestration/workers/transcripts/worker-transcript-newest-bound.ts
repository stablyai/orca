import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import { lineGroupStart } from '../../../../native-chat/transcript-decoding/transcript-line-groups'
import {
  boundMessage,
  MAX_WORKER_TRANSCRIPT_RESPONSE_BYTES,
  WIRE_SIZE_CLIPPED_WARNING,
  type TranscriptBoundState
} from './worker-transcript-payload'

/** Apply message bounds newest-first for archives; forward-page head bounds would lose the worker's final answer. */
export function boundWorkerTranscriptTail(
  messages: readonly NativeChatMessage[],
  maxBytes: number
): { messages: NativeChatMessage[]; limited: boolean; warnings: string[] } {
  const tail = boundNewestFirst(messages, maxBytes, undefined)
  return { messages: tail.messages, limited: tail.cut, warnings: tail.warnings }
}

/** A first page is the transcript's newest messages, so the byte budget drops its oldest, never the latest work. */
export function boundWorkerTranscriptNewest(
  messages: readonly NativeChatMessage[],
  transcriptPath?: string,
  /** Each message's line start: a page an older one continues below keeps a line's messages together. */
  lineOffsets?: readonly number[]
): {
  messages: NativeChatMessage[]
  limited: boolean
  warnings: string[]
  /** Indexes of kept messages whose blocks or text were cut. */
  shortened: number[]
} {
  const tail = boundNewestFirst(
    messages,
    MAX_WORKER_TRANSCRIPT_RESPONSE_BYTES,
    transcriptPath,
    lineOffsets
  )
  return {
    messages: tail.messages,
    limited: tail.cut || tail.clipped,
    warnings: tail.cut
      ? [...new Set([...tail.warnings, WIRE_SIZE_CLIPPED_WARNING])]
      : tail.warnings,
    shortened: tail.shortened
  }
}

function boundNewestFirst(
  messages: readonly NativeChatMessage[],
  maxBytes: number,
  transcriptPath: string | undefined,
  lineOffsets?: readonly number[]
): {
  messages: NativeChatMessage[]
  cut: boolean
  clipped: boolean
  warnings: string[]
  shortened: number[]
} {
  const state: TranscriptBoundState = { warnings: new Set<string>(), clipped: false }
  const newestLines: { message: NativeChatMessage; shortened: boolean }[][] = []
  let bytes = 2
  let cut = false
  let end = messages.length
  while (end > 0) {
    const start = lineOffsets ? lineGroupStart(lineOffsets, end - 1) : end - 1
    const line = messages.slice(start, end).map((message) => {
      state.shownContentCut = false
      const bounded = boundMessage(message, transcriptPath, state)
      return { message: bounded, shortened: Boolean(state.shownContentCut) }
    })
    const lineBytes = line.reduce((sum, entry) => sum + listedBytes(entry.message), 0)
    if (newestLines.length > 0 && bytes + lineBytes > maxBytes) {
      cut = true
      break
    }
    newestLines.push(line)
    bytes += lineBytes
    end = start
  }
  const kept = newestLines.toReversed().flat()
  return {
    messages: kept.map((entry) => entry.message),
    cut,
    clipped: state.clipped,
    warnings: [...state.warnings],
    shortened: kept.flatMap((entry, index) => (entry.shortened ? [index] : []))
  }
}

/** A message's JSON size with its separator in the response's message list. */
const listedBytes = (message: NativeChatMessage) =>
  Buffer.byteLength(JSON.stringify(message), 'utf8') + 1
