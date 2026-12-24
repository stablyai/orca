import { readOpenCodeNativeChatTranscriptFull } from './transcript-history/opencode/transcript-opencode'
import { canReadHermesTranscriptHere, hermesTranscriptDeps } from './transcript-hermes'
import { isENOENT } from '../filesystem/local-file-io/filesystem-path-containment'
import type { AgentType } from '../../shared/agent-status/contracts/agent-status-types'
import type {
  NativeChatMessage,
  NativeChatTurnLifecycle
} from '../../shared/native-chat/native-chat-types'
import { resolveNativeChatTranscriptAgent } from '../../shared/native-chat/native-chat-agent-support'
import { errorMessage } from '../../shared/errors/error-message'
import { resolveSessionFilePath, type ResolveSessionFileOptions } from './session-file-resolver'
import { openTranscriptReadStream } from './transcript-filesystem/wsl-transcript-fs-access'
import { wslTranscriptFsRefusal } from './transcript-filesystem/wsl-transcript-fs-error'
import { nativeChatLineDecoderForAgent } from './transcript-decoding/transcript-line-decoder-for-agent'
import { decodeTranscriptStream } from './transcript-streaming/transcript-stream-lines'
import {
  isZstdTranscriptPath,
  MAX_ZSTD_TRANSCRIPT_DECOMPRESSED_BYTES,
  zstdTranscriptStream
} from './transcript-streaming/transcript-zstd-decompression'

export type ReadTranscriptResult =
  | {
      messages: NativeChatMessage[]
      lifecycle?: NativeChatTurnLifecycle
      sourceEmpty?: boolean
      forkTipItemIds?: string[]
    }
  // notFound is retryable: the agent may not have flushed its transcript yet.
  | { error: string; notFound?: true }

export type ReadTranscriptOptions = ResolveSessionFileOptions & {
  filePath?: string
  sourceOrder?: boolean
  onDecodedBytes?: (bytes: number) => void
}

/** Read the full transcript with no message cap; skip malformed/unknown records using the tailer’s decoders. */
export async function readNativeChatTranscript(
  agent: AgentType,
  sessionId: string,
  options: ReadTranscriptOptions = {}
): Promise<ReadTranscriptResult> {
  if (agent === 'hermes') {
    return canReadHermesTranscriptHere(options)
      ? readOpenCodeNativeChatTranscriptFull(sessionId, hermesTranscriptDeps)
      : { error: 'Transcript unavailable', notFound: true }
  }
  if (resolveNativeChatTranscriptAgent(agent) === 'opencode') {
    return readOpenCodeNativeChatTranscriptFull(
      sessionId,
      {},
      undefined,
      agent === 'zcode' ? 'zcode' : undefined
    )
  }
  let filePath: string | null
  try {
    const opts = { ...options, includeCompressedCodex: options.includeCompressedCodex ?? true }
    filePath = options.filePath ?? (await resolveSessionFilePath(agent, sessionId, opts))
  } catch (err) {
    // Gate refusal is unavailable, never evidence that the transcript is missing.
    return { error: wslTranscriptFsRefusal(err).message }
  }
  if (!filePath) {
    return { error: `No transcript found for ${agent} session ${sessionId}`, notFound: true }
  }
  try {
    const decode = nativeChatLineDecoderForAgent(agent)
    if (decode) {
      return {
        messages: await readTranscript(filePath, decode, options)
      }
    }
    return { error: `Unsupported agent for Chat UI transcript: ${agent}` }
  } catch (err) {
    // First flush/rotation can race successful resolution; ENOENT remains retryable.
    if (isENOENT(err)) {
      return { error: errorMessage(err), notFound: true }
    }
    return { error: errorMessage(err) }
  }
}

async function readTranscript(
  filePath: string,
  decode: (line: string, fallbackId: string) => NativeChatMessage | null,
  options: Pick<ReadTranscriptOptions, 'sourceOrder' | 'onDecodedBytes'> = {}
): Promise<NativeChatMessage[]> {
  const compressed = isZstdTranscriptPath(filePath)
  const raw = openTranscriptReadStream(filePath, compressed ? {} : { encoding: 'utf-8' }, 'exact')
  const stream = compressed
    ? zstdTranscriptStream(raw, MAX_ZSTD_TRANSCRIPT_DECOMPRESSED_BYTES)
    : raw
  try {
    const decoded = await decodeTranscriptStream(
      stream,
      filePath,
      0,
      decode,
      true,
      Infinity,
      options.sourceOrder ?? false
    )
    options.onDecodedBytes?.(decoded.consumedBytes)
    return decoded.messages
  } finally {
    stream.destroy()
    raw.destroy()
  }
}
