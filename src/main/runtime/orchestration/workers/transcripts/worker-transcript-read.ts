import type { AgentType } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import { withoutRecordedCodexScripts } from '#shared/native-chat/tools/native-chat-codex-script-rows'
import { sliceAtCodeUnitLimit } from '../../../../../shared/text/surrogate-safe-text-slice'
import { resolveNativeChatTranscriptAgent } from '../../../../../shared/native-chat/native-chat-agent-support'
import type { OrchestrationWorkerReadFallbackReason } from '../../../../../shared/orchestration/workers/orchestration-worker-output'
import { findCodexArchivedRollout } from '../../../../codex/history/rollouts/codex-store-rollout'
import {
  hostCodexSessionsDirs,
  resolveSessionFilePath
} from '../../../../native-chat/session-file-resolver'
import { needsWslHostResolution } from '../../../../native-chat/transcript-discovery/host-readable-transcript-path'
import {
  nativeChatLineDecoderForAgent,
  type NativeChatLineDecoder
} from '../../../../native-chat/transcript-tail-reader'
import { decodeClaudeTranscriptLine } from '../../../../native-chat/transcript-decoding/transcript-line-decoders-claude'
import { decodeOmpTranscriptLine } from '../../../../native-chat/transcript-decoding/transcript-line-decoders-omp'
import {
  MAX_WORKER_TRANSCRIPT_BLOCK_CHARS,
  MAX_WORKER_TRANSCRIPT_INPUT_NODES,
  MAX_WORKER_TRANSCRIPT_RESPONSE_BYTES,
  WIRE_SIZE_CLIPPED_WARNING,
  boundWorkerTranscriptMessages,
  boundToolInput,
  clampWorkerTranscriptLimit
} from './worker-transcript-payload'
import { boundWorkerTranscriptNewest } from './worker-transcript-newest-bound'
import {
  boundNewestTranscriptRows,
  type NewestTranscriptRows
} from './worker-transcript-newest-rows'
import { readForwardLocalWorkerTranscriptPage } from './worker-transcript-local-read'
import type { TranscriptOlderBoundary } from './worker-transcript-local-read-types'
import { readTailLocalWorkerTranscriptPage } from './worker-transcript-local-tail-read'
import { readInitialWorkerTranscriptReusing } from './worker-transcript-initial-read-cache'
import { ZstdTranscriptSizeLimitError } from '../../../../native-chat/transcript-streaming/transcript-zstd-decompression'
import { AGENT_READ_MAX_LIMIT } from '#shared/agent-conversations/agent-conversation-contracts'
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
  /** Newest-first pages only: where the next older page ends; null once the file start is read. */
  older?: TranscriptOlderBoundary | null
  /** Newest-first pages only: indexes of `messages` whose shown blocks or text were cut. */
  shortened?: number[]
}

export type WorkerTranscriptReadResult = WorkerTranscriptReadFailure | WorkerTranscriptReadSuccess

export { canReadWorkerTranscript } from './worker-transcript-capability'

/** A backward read alone tells a compressed transcript that unpacks past the cap from a broken one. */
export type BackwardTranscriptReadResult =
  | WorkerTranscriptReadResult
  | { ok: false; reason: 'compressed_transcript_too_large'; warnings: string[] }

type WorkerTranscriptReadArgs = {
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
  /** Page backward (`orca agent read`): scan one bounded window, report the `older` boundary,
   *  and with `endingAt` read the newest messages before a prior page's boundary. */
  backward?: { endingAt?: TranscriptOlderBoundary }
}

export function readWorkerTranscript(
  args: WorkerTranscriptReadArgs & Required<Pick<WorkerTranscriptReadArgs, 'backward'>>
): Promise<BackwardTranscriptReadResult>
export function readWorkerTranscript(
  args: WorkerTranscriptReadArgs & { backward?: undefined }
): Promise<WorkerTranscriptReadResult>
export async function readWorkerTranscript(
  args: WorkerTranscriptReadArgs
): Promise<BackwardTranscriptReadResult> {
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
  const mayBeArchived = transcriptAgent === 'codex' && !readsWslTranscript(args)
  let filePath: string | null
  try {
    filePath = await resolveSessionFilePath(args.agent, args.sessionId, {
      transcriptPath: args.transcriptPath,
      wslDistro: args.wslDistro,
      includeCompressedCodex: true
    })
    if (!filePath && mayBeArchived) {
      filePath = await findArchivedCodexTranscript(args.sessionId)
    }
  } catch {
    return { ok: false, reason: 'transcript_unreadable', warnings: [] }
  }
  if (!filePath) {
    return { ok: false, reason: 'transcript_missing', warnings: [] }
  }
  // `agent read` pages up to its own advertised limit; the byte bound still caps the response.
  const limit = clampWorkerTranscriptLimit(
    args.limit,
    args.backward ? AGENT_READ_MAX_LIMIT : undefined
  )
  const readFrom = (path: string): Promise<BackwardTranscriptReadResult> => {
    const read = () => readResolvedWorkerTranscript(path, decode, limit, args)
    // A first read of an unchanged file serves its settled page; any other read scans.
    return args.offset === undefined &&
      args.backward?.endingAt === undefined &&
      args.expectedSourceFingerprint === undefined
      ? readInitialWorkerTranscriptReusing(
          path,
          [limit, decode, ...(args.backward ? ['backward'] : [])],
          read
        )
      : read()
  }
  const result = await readFrom(filePath)
  if (result.ok || result.reason === 'source_changed' || !mayBeArchived) {
    return result
  }
  // Archiving can move the file between finding it and opening it.
  const moved = await findArchivedCodexTranscript(args.sessionId).catch(() => null)
  return moved && moved !== filePath ? readFrom(moved) : result
}

function readsWslTranscript(args: { transcriptPath?: string; wslDistro?: string }): boolean {
  return Boolean(
    args.wslDistro?.trim() || (args.transcriptPath && needsWslHostResolution(args.transcriptPath))
  )
}

/** Orca archives a finished worker's thread, and a reference may hold only the thread's id. */
async function findArchivedCodexTranscript(threadId: string): Promise<string | null> {
  for (const sessionsDir of hostCodexSessionsDirs()) {
    const archived = await findCodexArchivedRollout(sessionsDir, threadId)
    if (archived) {
      return archived
    }
  }
  return null
}

function serializedTranscriptBytes(messages: readonly NativeChatMessage[]): number {
  return messages.reduce(
    (sum, message) => sum + Buffer.byteLength(JSON.stringify(message), 'utf8') + 1,
    2
  )
}

function clipMessageContent(message: NativeChatMessage, maxChars: number): NativeChatMessage {
  let clipped = false
  const blocks = message.blocks.map((block) => {
    if (block.type === 'text' && block.text.length > maxChars) {
      clipped = true
      return { ...block, text: `${sliceAtCodeUnitLimit(block.text, maxChars)}… (truncated)` }
    }
    if (block.type === 'tool-result' && block.output.length > maxChars) {
      clipped = true
      return { ...block, output: `${sliceAtCodeUnitLimit(block.output, maxChars)}… (truncated)` }
    }
    if (block.type === 'tool-call' && JSON.stringify(block.input ?? null).length > maxChars) {
      clipped = true
      const budget = { remaining: maxChars, nodes: MAX_WORKER_TRANSCRIPT_INPUT_NODES }
      const state = { warnings: new Set<string>(), clipped: false }
      return { ...block, input: boundToolInput(block.input, budget, 0, state) }
    }
    return block
  })
  return clipped ? { ...message, blocks } : message
}

/** A forward page is whole-line aligned; if a single leading frame exceeds the response budget,
 *  bound each child on its own so the cursor never advances past children the response omits. */
function expandOversizedLeadingGroup(
  messages: readonly NativeChatMessage[],
  bounded: ReturnType<typeof boundWorkerTranscriptMessages>,
  filePath: string
): ReturnType<typeof boundWorkerTranscriptMessages> {
  const kept = [...bounded.messages]
  const warnings = new Set(bounded.warnings)
  for (const message of messages.slice(bounded.messages.length)) {
    const single = boundWorkerTranscriptMessages([message], filePath)
    kept.push(...single.messages)
    for (const warning of single.warnings) {
      warnings.add(warning)
    }
  }
  if (serializedTranscriptBytes(kept) <= MAX_WORKER_TRANSCRIPT_RESPONSE_BYTES) {
    return { messages: kept, limited: true, warnings: [...warnings] }
  }
  // The whole frame must ship at once, so trim children's content to fit the shared wire budget.
  warnings.add(WIRE_SIZE_CLIPPED_WARNING)
  let low = 0
  let high = MAX_WORKER_TRANSCRIPT_BLOCK_CHARS
  let fitted: NativeChatMessage[] | undefined
  while (low <= high) {
    const mid = Math.floor((low + high) / 2)
    const attempt = kept.map((message) => clipMessageContent(message, mid))
    if (serializedTranscriptBytes(attempt) <= MAX_WORKER_TRANSCRIPT_RESPONSE_BYTES) {
      fitted = attempt
      low = mid + 1
    } else {
      high = mid - 1
    }
  }
  if (fitted) {
    return { messages: fitted, limited: true, warnings: [...warnings] }
  }
  // Too many children even without content, and the cursor cannot stop mid-line: say what is missing.
  const newest = boundWorkerTranscriptNewest(kept, filePath)
  warnings.add(
    `${kept.length - newest.messages.length} earlier message(s) in one oversized transcript record were omitted.`
  )
  return { messages: newest.messages, limited: true, warnings: [...warnings] }
}

function boundForwardPage(
  messages: readonly NativeChatMessage[],
  measured: ReturnType<typeof boundWorkerTranscriptMessages> | undefined,
  filePath: string
): ReturnType<typeof boundWorkerTranscriptMessages> {
  const bounded =
    measured && measured.messages.length === messages.length
      ? measured
      : boundWorkerTranscriptMessages(messages, filePath)
  return bounded.messages.length >= messages.length
    ? bounded
    : expandOversizedLeadingGroup(messages, bounded, filePath)
}

async function readResolvedWorkerTranscript(
  filePath: string,
  decode: NativeChatLineDecoder,
  limit: number,
  args: Pick<
    WorkerTranscriptReadArgs,
    'agent' | 'offset' | 'expectedSourceFingerprint' | 'expectedBoundaryCheckpoint' | 'backward'
  >
): Promise<BackwardTranscriptReadResult> {
  try {
    // `agent read` shows text whole, as a chat's entries; worker reads keep it compact.
    const textForm = args.backward ? 'whole' : 'clipped'
    // The bound that decided where a page stops is the page's own: computed once.
    let forwardBound: ReturnType<typeof boundWorkerTranscriptMessages> | undefined
    let newest: NewestTranscriptRows | undefined
    const page =
      args.offset === undefined
        ? await readTailLocalWorkerTranscriptPage(filePath, {
            limit,
            decode,
            turnObserver: args.backward?.endingAt
              ? null
              : nativeChatTurnEvidenceObserverForAgent(args.agent),
            keep: (messages, lineOffsets) =>
              (newest = boundNewestTranscriptRows(messages, {
                agent: args.agent,
                filePath,
                textForm,
                ...(args.backward ? { lineOffsets } : {})
              })).covered,
            ...(args.backward ? { backward: args.backward } : {})
          })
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
    // Before the bounds, which could clip the output that keeps a script row.
    const rows = newest?.rows ?? withoutRecordedCodexScripts(page.messages, args.agent)
    const bounded =
      newest ?? boundForwardPage(rows, rows === page.messages ? forwardBound : undefined, filePath)
    // A newest-first bound drops the page's oldest messages, which shifts the reply's index.
    const reply = page.messages[page.turn?.replyIndex ?? -1]
    const replyIndex = reply ? rows.indexOf(reply) - (rows.length - bounded.messages.length) : -1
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
      ...(turn ? { turn } : {}),
      ...(page.older !== undefined ? { older: page.older } : {}),
      ...(newest ? { shortened: newest.shortened } : {})
    }
  } catch (error) {
    // Worker reads keep reporting it as a parse failure.
    if (args.backward && error instanceof ZstdTranscriptSizeLimitError) {
      return { ok: false, reason: 'compressed_transcript_too_large', warnings: [] }
    }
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
