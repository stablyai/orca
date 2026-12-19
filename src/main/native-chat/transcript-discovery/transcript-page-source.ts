import type { AgentType } from '../../../shared/agent-status/contracts/agent-status-types'
import { HOST_COPY } from '../../../shared/host-copy/host-copy'
import {
  chatTranscriptOptions,
  resolveSessionFilePath,
  type ResolveSessionFileOptions
} from '../session-file-resolver'
import type { NativeChatLineDecoder } from '../transcript-decoding/transcript-line-decoder-for-agent'
import { wslTranscriptFsRefusal } from '../transcript-filesystem/wsl-transcript-fs-error'
import { transcriptSourceToken } from '../transcript-streaming/transcript-file-order'

export type TranscriptPageRequest = ResolveSessionFileOptions & {
  agent: AgentType
  sessionId: string
  filePath?: string
  limit: number
  beforeOffset?: number
  /** Codex only: the `transcriptSource` of the row `beforeOffset` came from. */
  beforeSource?: string
  sourceOrder?: boolean
}

export async function resolveTranscriptPageSource(
  args: TranscriptPageRequest,
  decode: NativeChatLineDecoder,
  signal?: AbortSignal
): Promise<{ filePath: string } | { error: string; notFound?: true }> {
  const opts = chatTranscriptOptions(args)
  const lookup = (followCodexContinuation: boolean) =>
    resolveSessionFilePath(args.agent, args.sessionId, { ...opts, followCodexContinuation }, signal)
  try {
    const filePath = args.filePath ?? (await lookup(true))
    signal?.throwIfAborted()
    if (!filePath) {
      return { error: HOST_COPY.transcriptUnavailable, notFound: true }
    }
    if (args.beforeOffset === undefined || args.beforeSource === undefined) {
      return { filePath }
    }
    const source = transcriptSourceToken(filePath, decode)
    if (source === undefined || source === args.beforeSource) {
      return { filePath }
    }
    // Discovery may now prefer a continuation over the file that issued the cursor.
    const original = args.filePath ? null : await lookup(false)
    signal?.throwIfAborted()
    return original && transcriptSourceToken(original, decode) === args.beforeSource
      ? { filePath: original }
      : { error: HOST_COPY.transcriptUnavailable }
  } catch (error) {
    signal?.throwIfAborted()
    return { error: wslTranscriptFsRefusal(error).message }
  }
}
