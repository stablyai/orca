import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import type {
  NativeChatLineDecoder,
  readNativeChatTranscriptTailFile
} from '../transcript-tail-reader'
import type { SubscribeNativeChatTranscriptArgs } from '../transcript-watching/transcript-watch-contract'
import { codexSegmentsBefore } from './codex-transcript-segments'
import {
  inTipOrder,
  transcriptSourceToken,
  type TranscriptPageSource
} from './transcript-page-source'

/** The newest rows from the files a Codex continuation took over from. */
export async function readCodexHistoryBefore(
  readTail: typeof readNativeChatTranscriptTailFile,
  from: TranscriptPageSource,
  limit: number,
  decode: NativeChatLineDecoder,
  signal?: AbortSignal
): Promise<{ messages: NativeChatMessage[]; hasMore: boolean }> {
  let messages: NativeChatMessage[] = []
  if (from.tip === undefined) {
    return { messages, hasMore: false }
  }
  for await (const segment of codexSegmentsBefore(from, signal)) {
    if (messages.length >= limit) {
      return { messages, hasMore: true }
    }
    const page = await readTail(
      segment.filePath,
      limit - messages.length,
      decode,
      true,
      segment.endOffset,
      null,
      signal,
      undefined,
      true
    )
    messages = [...inTipOrder(page.messages, { ...segment, tip: from.tip }), ...messages]
    if (page.hasMore) {
      return { messages, hasMore: true }
    }
  }
  return { messages, hasMore: false }
}

/** The watcher tails one file, so its underfilled windows are topped up with the history that file continues. */
export function withCodexHistoryBefore(
  readTail: typeof readNativeChatTranscriptTailFile,
  store: string | undefined,
  decode: NativeChatLineDecoder,
  args: SubscribeNativeChatTranscriptArgs
): SubscribeNativeChatTranscriptArgs {
  const { initialLimit } = args
  if (!args.followCodexContinuation || !args.sourceOrder || initialLimit === undefined) {
    return args
  }
  return {
    ...args,
    topUpWindow: async (filePath, page, signal) => {
      if (page.hasMore) {
        return page
      }
      const older = await readCodexHistoryBefore(
        readTail,
        { filePath, store, shift: 0, tip: transcriptSourceToken(filePath, decode) },
        initialLimit - page.messages.length,
        decode,
        signal
      ).catch(() => {
        signal.throwIfAborted()
        return null
      })
      return older
        ? {
            ...page,
            messages: [...older.messages, ...page.messages],
            hasMore: older.hasMore,
            beforeOffset: older.messages[0]?.transcriptOrder ?? page.beforeOffset
          }
        : page
    }
  }
}
