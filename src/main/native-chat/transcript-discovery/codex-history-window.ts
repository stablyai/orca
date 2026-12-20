import type { NativeChatMessage } from '../../../shared/native-chat/native-chat-types'
import type {
  NativeChatLineDecoder,
  readNativeChatTranscriptTailFile
} from '../transcript-tail-reader'
import type { SubscribeNativeChatTranscriptArgs } from '../transcript-watching/transcript-watch-contract'
import { transcriptSourceToken } from '../transcript-streaming/transcript-file-order'
import { codexSegmentsBefore } from './codex-transcript-segments'
import { inTipOrder, type TranscriptPageSource } from './transcript-page-source'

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

/** The watcher tails one file, so its windows are topped up with the history that file continues. */
export async function withCodexHistoryBefore(
  readTail: typeof readNativeChatTranscriptTailFile,
  location: Pick<TranscriptPageSource, 'filePath' | 'store'>,
  decode: NativeChatLineDecoder,
  args: SubscribeNativeChatTranscriptArgs,
  signal?: AbortSignal
): Promise<SubscribeNativeChatTranscriptArgs> {
  const { initialLimit, onInitialSnapshot, onReplace } = args
  if (!args.followCodexContinuation || !args.sourceOrder || initialLimit === undefined) {
    return args
  }
  const source = { ...location, shift: 0, tip: transcriptSourceToken(location.filePath, decode) }
  const older = await readCodexHistoryBefore(readTail, source, initialLimit, decode, signal).catch(
    () => {
      signal?.throwIfAborted()
      return null
    }
  )
  if (!older?.messages.length) {
    return args
  }
  const topUp = (
    messages: NativeChatMessage[],
    hasMore: boolean,
    beforeOffset: number
  ): [NativeChatMessage[], boolean, number] => {
    if (hasMore) {
      return [messages, hasMore, beforeOffset]
    }
    const start = Math.max(0, older.messages.length - Math.max(0, initialLimit - messages.length))
    const added = older.messages.slice(start)
    return [
      [...added, ...messages],
      older.hasMore || start > 0,
      added[0]?.transcriptOrder ?? beforeOffset
    ]
  }
  return {
    ...args,
    onInitialSnapshot:
      onInitialSnapshot &&
      ((messages, hasMore, beforeOffset, error, lifecycle) =>
        error
          ? onInitialSnapshot(messages, hasMore, beforeOffset, error, lifecycle)
          : onInitialSnapshot(...topUp(messages, hasMore, beforeOffset), error, lifecycle)),
    onReplace:
      onReplace &&
      ((messages, hasMore, beforeOffset, lifecycle) =>
        onReplace(...topUp(messages, hasMore, beforeOffset), lifecycle))
  }
}
