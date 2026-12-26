import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import { boundWorkerTranscriptNewest } from './worker-transcript-newest-bound'
import {
  boundWorkerTranscriptMessages,
  clampWorkerTranscriptLimit
} from './worker-transcript-payload'

/** Select the page, then bound it, so the byte budget trims only this page; resume at `end`.
 *  Omit `start` for an initial tail read: return the newest messages bounded newest-first, with `end` at EOF. */
export function pageWorkerTranscriptMessages(args: {
  messages: readonly NativeChatMessage[]
  start: number | undefined
  limit: number | undefined
  /** Archives were bounded when saved; bounding again would re-clip their markers. */
  alreadyBounded?: boolean
}): { messages: NativeChatMessage[]; end: number; limited: boolean; warnings: string[] } {
  const limit = clampWorkerTranscriptLimit(args.limit)
  if (args.start === undefined) {
    const sliceStart = Math.max(0, args.messages.length - limit)
    const selected = args.messages.slice(sliceStart)
    const page = args.alreadyBounded
      ? { messages: selected, limited: false, warnings: [] }
      : boundWorkerTranscriptNewest(selected)
    return {
      messages: page.messages,
      end: args.messages.length,
      limited: page.limited || sliceStart > 0,
      warnings: page.warnings
    }
  }
  const start = Math.min(args.start, args.messages.length)
  const selected = args.messages.slice(start, start + limit)
  const page = args.alreadyBounded
    ? { messages: selected, limited: false, warnings: [] }
    : boundWorkerTranscriptMessages(selected)
  const end = start + page.messages.length
  return {
    messages: page.messages,
    end,
    limited: page.limited || end < args.messages.length,
    warnings: page.warnings
  }
}
