import type { AgentType } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import { resolveNativeChatTranscriptAgent } from '../../../../../shared/native-chat/native-chat-agent-support'
import type { OrchestrationWorkerReadFallbackReason } from '../../../../../shared/orchestration/workers/orchestration-worker-output'
import { resolveSessionFilePath } from '../../../../native-chat/session-file-resolver'
import {
  nativeChatLineDecoderForAgent,
  type NativeChatLineDecoder
} from '../../../../native-chat/transcript-tail-reader'
import { decodeClaudeTranscriptLine } from '../../../../native-chat/transcript-decoding/transcript-line-decoders-claude'
import { decodeOmpTranscriptLine } from '../../../../native-chat/transcript-decoding/transcript-line-decoders-omp'
import {
  boundWorkerTranscriptMessages,
  boundWorkerTranscriptNewest,
  clampWorkerTranscriptLimit
} from './worker-transcript-payload'
import {
  readForwardLocalWorkerTranscriptPage,
  readInitialLocalWorkerTranscriptPage
} from './worker-transcript-local-read'
import { readInitialWorkerTranscriptReusing } from './worker-transcript-initial-read-cache'
import {
  nativeChatTurnEvidenceObserverForAgent,
  type NativeChatTurnEvidence
} from '../../../../native-chat/transcript-decoding/transcript-turn-evidence'

type WorkerTranscriptReadFailure = {
  ok: false
  reason: OrchestrationWorkerReadFallbackReason | 'source_changed'
  warnings: string[]
}

export type WorkerTranscriptReadSuccess = {
  ok: true
  filePath: string
  sourceFingerprint: string
  boundaryCheckpoint: string
  messages: NativeChatMessage[]
  nextOffset: number
  limited: boolean
  clipping: string[]
  warnings: string[]
  /** A first page's newest turn marker, decoded from the same bytes as its messages; cursor
   *  pages carry none. */
  turn?: NativeChatTurnEvidence
}

export type WorkerTranscriptReadResult = WorkerTranscriptReadFailure | WorkerTranscriptReadSuccess

export { canReadWorkerTranscript } from './worker-transcript-capability'

export async function readWorkerTranscript(args: {
  agent: AgentType
  sessionId: string
  transcriptPath?: string
  /** Attested local WSL distro. Keeps host path translation on the selected guest. */
  wslDistro?: string
  offset?: number
  limit?: number
  /** Prior file identity from the cursor owner, when it retains that evidence. */
  expectedSourceFingerprint?: string
  /** Hash of the bounded content immediately before a cursor offset. */
  expectedBoundaryCheckpoint?: string
}): Promise<WorkerTranscriptReadResult> {
  const transcriptAgent = resolveNativeChatTranscriptAgent(args.agent)
  if (!transcriptAgent) {
    return { ok: false, reason: 'provider_unsupported', warnings: [] }
  }
  // Workers read text; the chat's wordless turn markers have none to give.
  const decode =
    transcriptAgent === 'claude'
      ? decodeClaudeTranscriptLine
      : transcriptAgent === 'omp'
        ? decodeOmpTranscriptLine
        : nativeChatLineDecoderForAgent(args.agent)
  if (!decode) {
    return { ok: false, reason: 'provider_unsupported', warnings: [] }
  }
  // The initial page scans newest-first; direction-aware decoders must canonicalize completions there.
  const decodeReverse =
    transcriptAgent === 'claude' || transcriptAgent === 'omp'
      ? decode
      : (nativeChatLineDecoderForAgent(args.agent, 'reverse') ?? decode)
  let filePath: string | null
  try {
    filePath = await resolveSessionFilePath(args.agent, args.sessionId, {
      transcriptPath: args.transcriptPath,
      wslDistro: args.wslDistro,
      includeCompressedCodex: true
    })
  } catch {
    return { ok: false, reason: 'transcript_unreadable', warnings: [] }
  }
  if (!filePath) {
    return { ok: false, reason: 'transcript_missing', warnings: [] }
  }
  const limit = clampWorkerTranscriptLimit(args.limit)
  const resolvedPath = filePath
  const read = () => readResolvedWorkerTranscript(resolvedPath, decode, decodeReverse, limit, args)
  // A first read of an unchanged file serves its settled page; any other read scans.
  // Why: key by the stable agent variant, not the decoder closure a stateful agent mints per read.
  return args.offset === undefined && args.expectedSourceFingerprint === undefined
    ? readInitialWorkerTranscriptReusing(resolvedPath, [limit, transcriptAgent], read)
    : read()
}

async function readResolvedWorkerTranscript(
  filePath: string,
  decode: NativeChatLineDecoder,
  decodeReverse: NativeChatLineDecoder,
  limit: number,
  args: Pick<
    Parameters<typeof readWorkerTranscript>[0],
    'agent' | 'offset' | 'expectedSourceFingerprint' | 'expectedBoundaryCheckpoint'
  >
): Promise<WorkerTranscriptReadResult> {
  try {
    // The bound that decided where a forward page stops is the page's own: computed once.
    let forwardBound: ReturnType<typeof boundWorkerTranscriptMessages> | undefined
    const page =
      args.offset === undefined
        ? await readInitialLocalWorkerTranscriptPage(
            filePath,
            limit,
            decodeReverse,
            nativeChatTurnEvidenceObserverForAgent(args.agent)
          )
        : await readForwardLocalWorkerTranscriptPage(
            filePath,
            args.offset,
            limit,
            decode,
            args.expectedBoundaryCheckpoint,
            (messages) =>
              (forwardBound = boundWorkerTranscriptMessages(messages, filePath)).messages.length
          )
    if (!page.ok) {
      return page
    }
    if (
      args.expectedSourceFingerprint &&
      page.sourceFingerprint !== args.expectedSourceFingerprint
    ) {
      return { ok: false, reason: 'source_changed', warnings: [] }
    }
    const bounded =
      args.offset === undefined
        ? boundWorkerTranscriptNewest(page.messages, filePath)
        : (forwardBound ?? boundWorkerTranscriptMessages(page.messages, filePath))
    // A newest-first bound drops the page's oldest messages, which shifts the reply's index.
    const dropped = page.messages.length - bounded.messages.length
    const replyIndex = (page.turn?.replyIndex ?? -1) - dropped
    const turn =
      page.turn?.state === 'completed'
        ? replyIndex >= 0
          ? { ...page.turn, replyIndex }
          : undefined
        : page.turn
    return {
      ok: true,
      filePath,
      sourceFingerprint: page.sourceFingerprint,
      boundaryCheckpoint: page.boundaryCheckpoint,
      messages: bounded.messages,
      nextOffset: page.nextOffset,
      limited: page.limited || bounded.limited,
      clipping: [
        ...(page.limited ? ['message_limit_or_scan_window'] : []),
        ...(bounded.limited ? ['transcript_payload'] : [])
      ],
      warnings: [...page.warnings, ...bounded.warnings],
      ...(turn ? { turn } : {})
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code
    return {
      ok: false,
      reason:
        code === 'ENOENT'
          ? 'transcript_missing'
          : code === 'EACCES' || code === 'EPERM'
            ? 'transcript_unreadable'
            : 'transcript_parse_failed',
      warnings: []
    }
  }
}
