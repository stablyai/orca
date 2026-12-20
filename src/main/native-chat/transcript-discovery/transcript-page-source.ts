import type { AgentType } from '../../../shared/agent-status/contracts/agent-status-types'
import { HOST_COPY } from '../../../shared/host-copy/host-copy'
import type { NativeChatMessage } from '../../../shared/native-chat/native-chat-types'
import {
  chatTranscriptOptions,
  resolveSessionFilePath,
  type ResolveSessionFileOptions
} from '../session-file-resolver'
import type { NativeChatLineDecoder } from '../transcript-decoding/transcript-line-decoder-for-agent'
import { wslTranscriptFsRefusal } from '../transcript-filesystem/wsl-transcript-fs-error'
import { transcriptSourceToken } from '../transcript-streaming/transcript-file-order'
import {
  findCodexSegment,
  codexSegmentsBefore,
  type CodexTranscriptSegment
} from './codex-transcript-segments'

export type TranscriptPageRequest = ResolveSessionFileOptions & {
  agent: AgentType
  sessionId: string
  filePath?: string
  limit: number
  beforeOffset?: number
  /** Codex only: the `transcriptSource` of the row `beforeOffset` came from; alone, it pins a fresh read. */
  beforeSource?: string
  sourceOrder?: boolean
}

/** `tip` is the token of the file whose rows are unshifted; every row of one read shares it. */
export type TranscriptPageSource = CodexTranscriptSegment & { tip?: string }

/** Rows from earlier files get negative positions, so they sort before the tip's own rows. */
export function inTipOrder(
  messages: NativeChatMessage[],
  { tip, shift }: TranscriptPageSource
): NativeChatMessage[] {
  return shift === 0
    ? messages
    : messages.map((message) => ({
        ...message,
        transcriptOrder: (message.transcriptOrder ?? 0) - shift,
        transcriptSource: `${tip}.${shift}`
      }))
}

export async function resolveTranscriptPageSource(
  args: TranscriptPageRequest,
  decode: NativeChatLineDecoder,
  signal?: AbortSignal
): Promise<TranscriptPageSource | { error: string; notFound?: true }> {
  const { beforeOffset, beforeSource } = args
  const opts = chatTranscriptOptions(args)
  const lookup = (followCodexContinuation: boolean) =>
    resolveSessionFilePath(args.agent, args.sessionId, { ...opts, followCodexContinuation }, signal)
  try {
    // A cursor without its source can only count bytes in the thread's original file.
    const follow =
      args.followCodexContinuation === true &&
      (beforeOffset === undefined || beforeSource !== undefined)
    const filePath = args.filePath ?? (await lookup(follow))
    signal?.throwIfAborted()
    if (!filePath) {
      return { error: HOST_COPY.transcriptUnavailable, notFound: true }
    }
    const current = transcriptSourceToken(filePath, decode)
    if ((beforeOffset ?? 0) < 0 && (!follow || !current || !beforeSource)) {
      return { error: HOST_COPY.transcriptUnavailable }
    }
    if (current === undefined || beforeSource === undefined) {
      return { filePath, shift: 0, endOffset: beforeOffset, tip: current }
    }
    if (!/^[\w-]{43}(?:\.[1-9]\d{0,15})?$/.test(beforeSource)) {
      return { error: HOST_COPY.transcriptUnavailable }
    }
    const [tip, shiftText = '0'] = beforeSource.split('.')
    const isTip = (file: string) => transcriptSourceToken(file, decode) === tip
    const tipFile = isTip(filePath)
      ? filePath
      : args.filePath
        ? null
        : await findCodexSegment(filePath, args.sessionId, isTip, signal)
    signal?.throwIfAborted()
    const start = tipFile ? { filePath: tipFile, shift: 0 } : null
    if (start && beforeOffset === undefined) {
      return { ...start, tip }
    }
    const segment = start && (await segmentAtShift(start, Number(shiftText), signal))
    const endOffset = (beforeOffset ?? 0) + (segment?.shift ?? 0)
    return segment && endOffset >= 0
      ? { ...segment, tip, endOffset: Math.min(endOffset, segment.endOffset ?? endOffset) }
      : { error: HOST_COPY.transcriptUnavailable }
  } catch (error) {
    signal?.throwIfAborted()
    return { error: wslTranscriptFsRefusal(error).message }
  }
}

async function segmentAtShift(
  start: CodexTranscriptSegment,
  shift: number,
  signal?: AbortSignal
): Promise<CodexTranscriptSegment | null> {
  if (shift === 0) {
    return start
  }
  for await (const segment of codexSegmentsBefore(start, signal)) {
    if (segment.shift === shift) {
      return segment
    }
  }
  return null
}
