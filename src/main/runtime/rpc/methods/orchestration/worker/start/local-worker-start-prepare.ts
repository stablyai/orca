import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { resolveWorkerStartReadinessTimeoutMs } from '../../../../../../../shared/orchestration/orchestration-timing-budgets'
import { prepareAttachedStart } from '../../../../../orchestration/workers/attach/attached-start'
import { workerModeForAccount } from './launch/worker-account-launch'
import { decideStartMode } from './worker-chat-lineage'
import { withArchiveResume } from './worker-start-archive-resume'
import type { WorkerStartInput } from './worker-start-input'

/** The start's mode and lineage; a worker on a chosen account runs in a terminal. */
export function decideAccountStartMode(
  runtime: Parameters<typeof decideStartMode>[0],
  db: OrchestrationDb,
  params: Parameters<typeof decideStartMode>[2] &
    Pick<WorkerStartInput, 'account' | 'accountGrant'>,
  caller: Parameters<typeof decideStartMode>[3],
  followUp: Parameters<typeof decideStartMode>[4]
): { chatLineage: boolean; mode: ReturnType<typeof workerModeForAccount> } {
  const decided = decideStartMode(runtime, db, params, caller, followUp)
  return { chatLineage: decided.chatLineage, mode: workerModeForAccount(decided.mode, params) }
}

/** A local start's params once an archived turn and an attach target are resolved. */
export async function prepareLocalWorkerStart<T extends WorkerStartInput>(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  linkedParams: T
) {
  const timeoutMs = resolveWorkerStartReadinessTimeoutMs(linkedParams.timeoutMs)
  const archived = await withArchiveResume(runtime, { ...linkedParams, timeoutMs })
  return { archived, attached: await prepareAttachedStart(runtime, db, archived) }
}
