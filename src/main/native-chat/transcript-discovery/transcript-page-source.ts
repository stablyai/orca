import { createHash } from 'node:crypto'
import type { AgentType } from '../../../shared/agent-status/contracts/agent-status-types'
import { HOST_COPY } from '../../../shared/host-copy/host-copy'
import type { NativeChatMessage } from '../../../shared/native-chat/native-chat-types'
import type { ResolveSessionFileOptions } from '../session-file-resolver'
import type { NativeChatLineDecoder } from '../transcript-decoding/transcript-decoded-line'
import { nativeChatLineDecoderForAgent } from '../transcript-decoding/transcript-line-decoder-for-agent'
import { wslTranscriptFsRefusal } from '../transcript-filesystem/wsl-transcript-fs-error'
import {
  resolveChatSource,
  localStore,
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

/** Codex only: opaque file identity, since a continuation can move a session to another file. */
export function transcriptSourceToken(
  filePath: string,
  decode: NativeChatLineDecoder
): string | undefined {
  if (decode !== nativeChatLineDecoderForAgent('codex')) {
    return undefined
  }
  // Offsets count decompressed bytes, so a rollout and its compressed twin share cursors.
  return createHash('sha256')
    .update(filePath.replace(/\.zstd?$/i, ''))
    .digest('base64url')
}

export function withTranscriptSource(
  messages: NativeChatMessage[],
  transcriptSource: string | undefined
): NativeChatMessage[] {
  return transcriptSource === undefined
    ? messages
    : messages.map((message) => ({ ...message, transcriptSource }))
}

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
  try {
    // A cursor without its source can only count bytes in the thread's original file.
    const follow =
      args.followCodexContinuation === true &&
      (beforeOffset === undefined || beforeSource !== undefined)
    const source = await resolveChatSource({ ...args, followCodexContinuation: follow }, signal)
    if (!source) {
      return { error: HOST_COPY.transcriptUnavailable, notFound: true }
    }
    const { filePath, store } = source
    const current = transcriptSourceToken(filePath, decode)
    if ((beforeOffset ?? 0) < 0 && (!follow || !current || !beforeSource)) {
      return { error: HOST_COPY.transcriptUnavailable }
    }
    if (current === undefined || beforeSource === undefined) {
      return { ...source, shift: 0, endOffset: beforeOffset, tip: current }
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
        : await findCodexSegment(store ?? localStore(filePath), args.sessionId, isTip, signal)
    signal?.throwIfAborted()
    const start = tipFile ? { filePath: tipFile, store, shift: 0 } : null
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
