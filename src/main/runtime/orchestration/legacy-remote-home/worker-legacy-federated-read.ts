import type { RuntimeOrchestrationPart } from '../runtime-orchestration-part'
import type { ORCHESTRATION_WORKER_READ_SOURCES } from '#shared/orchestration/workers/orchestration-worker-output'
import type { RuntimeTerminalRead } from '#shared/terminal/runtime/runtime-terminal-contracts'
import { OrchestrationError } from '../orchestration-error'
import {
  createWorkerOutputSourceIdentity,
  decodeWorkerOutputCursor,
  encodeWorkerOutputCursor
} from '../workers/transcripts/worker-output-cursor'
import type { resolvePinnedFederatedServer } from './pinned-federated-server'

// Old peers expose only terminal reads; retain fences and cursor scope instead of silently degrading transcript cursors.
export async function readLegacyFederatedTerminal(args: {
  runtime: {
    parts: { orchestration: Pick<RuntimeOrchestrationPart, 'callOrchestrationWorkerServer'> }
  }
  server: Awaited<ReturnType<typeof resolvePinnedFederatedServer>>
  federated: Parameters<typeof resolvePinnedFederatedServer>[1]
  workerState: string
  dispatchId: string
  source: (typeof ORCHESTRATION_WORKER_READ_SOURCES)[number] | undefined
  cursor: string | number | undefined
  limit: number | undefined
}) {
  const cursor = decodeWorkerOutputCursor(args.cursor, args.dispatchId)
  if (args.source === 'transcript' || cursor?.source === 'transcript') {
    throw new OrchestrationError(
      'transcript_required',
      `Connected server ${args.server.name} does not support structured worker output.`,
      { reason: 'remote_capability_unavailable' }
    )
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: federationRead answers this shape.
  const remote = (await args.runtime.parts.orchestration.callOrchestrationWorkerServer(
    args.server.environmentId,
    'orchestration.federationRead',
    {
      dispatchId: args.dispatchId,
      cursor: cursor?.source === 'terminal' ? cursor.position : undefined,
      limit: args.limit
    },
    15_000,
    undefined,
    { expectedEnvironmentPairingRevision: args.server.pairingRevision }
  )) as { runtimeEpoch: string; terminal: RuntimeTerminalRead }
  const sourceIdentity = createWorkerOutputSourceIdentity([
    'legacy-remote-terminal',
    args.federated.peer_fingerprint,
    args.dispatchId,
    remote.runtimeEpoch
  ])
  if (
    cursor?.source === 'terminal' &&
    cursor.sourceIdentity !== null &&
    cursor.sourceIdentity !== sourceIdentity
  ) {
    throw new OrchestrationError(
      'source_changed',
      'The worker output source changed. Start a fresh worker-read without the old cursor.'
    )
  }
  const nextPosition =
    remote.terminal.nextCursor !== null && /^\d+$/.test(remote.terminal.nextCursor)
      ? Number.parseInt(remote.terminal.nextCursor, 10)
      : null
  return {
    dispatchId: args.dispatchId,
    source: 'terminal' as const,
    sourceIdentity,
    terminal: remote.terminal,
    cursor:
      nextPosition === null
        ? null
        : encodeWorkerOutputCursor(args.dispatchId, 'terminal', sourceIdentity, nextPosition),
    status: { worker: args.workerState, terminal: remote.terminal.status },
    fallbackReason: 'remote_capability_unavailable' as const,
    sourceExact: false,
    contentComplete: false,
    clipping: ['terminal_fallback'],
    warnings: [],
    server: { environmentId: args.server.environmentId, name: args.server.name },
    remoteRuntimeEpoch: remote.runtimeEpoch
  }
}
