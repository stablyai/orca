import type { OrcaRuntimeService } from '../../orca-runtime'
import { OrchestrationError } from '../orchestration-error'
import { getRemoteDispatch } from '../db/remote-owned/remote-dispatch-records'
import { getRemoteRunLink } from '../db/remote-owned/remote-run-links'
import { callRemoteOwnedServer } from '../federation/remote-owned/remote-owned-calls'
import { COORDINATOR_HOST_ID } from '#shared/orchestration/hosts/host-registry-contract'
import { parentWorktreeId } from '../workers/attach/attached-start'
import { attachedJobCommand } from '../workers/attach/attached-git-guard'
import { parentHost } from './host-attach-placement'

const SHOW_TIMEOUT_MS = 10_000

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** The worktree a remote worker runs in, as its own server says (this Orca does not keep it). */
async function remoteWorktreeId(runtime: OrcaRuntimeService, dispatchId: string): Promise<string> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const record = getRemoteDispatch(db, dispatchId)
  const link = record ? getRemoteRunLink(db, record.conversation_id) : undefined
  if (!record || !link) {
    throw new OrchestrationError(
      'dispatch_not_found',
      `No open link to the server running ${dispatchId}.`
    )
  }
  const shown = await callRemoteOwnedServer(runtime, link, {
    method: 'orchestration.workerShow',
    params: { dispatch: dispatchId },
    timeoutMs: SHOW_TIMEOUT_MS,
    whileLink: ['open']
  })
  const worker = isRecord(shown) && isRecord(shown.worker) ? shown.worker : null
  if (!worker || typeof worker.worktreeId !== 'string') {
    throw new OrchestrationError(
      'invalid_argument',
      `${dispatchId} has no worktree on its server yet; run the job once it started. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  return worker.worktreeId
}

/**
 * `job-start --with <dispatch>` (arch §10): the job runs on that worker's host, in its worktree, as
 * a tester: its own shell sets up the read-only git guard and private temp/cache/output dirs
 * around the command and removes them after.
 */
export async function attachedJobTarget(
  runtime: OrcaRuntimeService,
  dispatchId: string,
  command: string
): Promise<{ on: string; worktree: string; command: string }> {
  const environmentId = parentHost(runtime, dispatchId)
  const worktreeId =
    environmentId === COORDINATOR_HOST_ID
      ? parentWorktreeId(runtime.parts.orchestration.getOrchestrationDb(), dispatchId)
      : await remoteWorktreeId(runtime, dispatchId)
  return { on: environmentId, worktree: `id:${worktreeId}`, command: attachedJobCommand(command) }
}
