import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import type { z } from 'zod'
import {
  WorkerAccountGrantRef,
  type WorkerAccountGrantRefValue,
  type WorkerAccountSwitchParams
} from '../../../../shared/orchestration/worker-accounts/worker-account-grant'
import type { OrchestrationDb } from '../db/orchestration-db'
import { OrchestrationError } from '../orchestration-error'
import type {
  WorkerAccountSwitchChange,
  WorkerAccountSwitchOutcome
} from '../workers/restart-resume/terminal-worker-restart-resume'
import { putWorkerAccountGrant, readStoredGrant } from './worker-account-grant-store'

type SwitchRuntime = {
  getOrchestrationDb: () => OrchestrationDb
  closeTerminal: (handle: string) => Promise<unknown>
  resumeWorkerOnSwitchedAccount: (
    dispatchId: string,
    change: WorkerAccountSwitchChange
  ) => Promise<WorkerAccountSwitchOutcome>
}

export type WorkerAccountSwitchState = WorkerAccountSwitchOutcome | 'stale'

function currentGrant(db: OrchestrationDb, dispatchId: string): WorkerAccountGrantRefValue | null {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the SELECT names exactly this column.
  const row = db.db
    .prepare(
      `SELECT json_extract(start_options, '$.account') AS account FROM worker_dispatches
       WHERE dispatch_id = ? AND json_valid(start_options)`
    )
    .get(dispatchId) as { account: string | null } | undefined
  try {
    const parsed = WorkerAccountGrantRef.safeParse(JSON.parse(row?.account ?? 'null'))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/**
 * On the worker host: the coordinator running `dispatchId` here moves it to another account. Only a
 * worker still on the grant the coordinator names, and resting, moves; the Dispatch records the new
 * grant once the conversation resumed on it. A repeat of the same switch answers what it did.
 */
const switching = new Set<string>()

export async function switchWorkerAccount(
  runtime: SwitchRuntime,
  params: z.infer<typeof WorkerAccountSwitchParams>,
  peerRun: { run_id: string; peer_fingerprint: string }
): Promise<{ state: WorkerAccountSwitchState }> {
  // Taken before any await: one switch of a worker at a time, checked and committed as one.
  if (switching.has(params.dispatchId)) {
    return { state: 'busy' }
  }
  switching.add(params.dispatchId)
  try {
    return await switchOnce(runtime, params, peerRun)
  } finally {
    switching.delete(params.dispatchId)
  }
}

async function switchOnce(
  runtime: SwitchRuntime,
  params: z.infer<typeof WorkerAccountSwitchParams>,
  peerRun: { run_id: string; peer_fingerprint: string }
): Promise<{ state: WorkerAccountSwitchState }> {
  const db = runtime.getOrchestrationDb()
  const dispatch = db.dispatches.getDispatchContextById(params.dispatchId)
  if (dispatch?.run_id !== peerRun.run_id) {
    throw new OrchestrationError(
      'invalid_argument',
      `No worker ${params.dispatchId} of this Run here. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  const userData = getAppEnvironment().getPath('userData')
  const current = currentGrant(db, params.dispatchId)
  if (current?.grantId === params.grant.grantId) {
    return { state: 'switched' }
  }
  if (
    current?.grantId !== params.expectedGrantId ||
    !(await readStoredGrant(userData, peerRun.peer_fingerprint, current.grantId))
  ) {
    return { state: 'stale' }
  }
  const { grant } = params
  await putWorkerAccountGrant(userData, grant, peerRun.peer_fingerprint)
  const switchTo = { grantId: grant.grantId, agent: grant.agent, accountId: grant.accountId }
  const oldHandle = dispatch.assignee_handle
  const state = await runtime.resumeWorkerOnSwitchedAccount(params.dispatchId, {
    oldHandle,
    switchTo,
    mutationId: `${params.dispatchId}:account-switch:${grant.grantId}`,
    restGeneration: params.expectedRestGeneration
  })
  if (state === 'switched') {
    db.db
      .prepare(
        `UPDATE worker_dispatches SET start_options = json_set(start_options, '$.account', json(?))
         WHERE dispatch_id = ? AND json_valid(start_options)`
      )
      .run(JSON.stringify(switchTo), params.dispatchId)
    // Its agent ended before the resume; the shell left behind belongs to nobody now.
    if (oldHandle) {
      await runtime.closeTerminal(oldHandle).catch(() => undefined)
    }
  }
  return { state }
}
