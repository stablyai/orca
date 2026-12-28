import type { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import {
  applyWaitForSetupOutcome,
  type WorkerEffect,
  type WorkerSetupReceipt
} from '../placement/worker-placement-topology'
import { watchStructuredWorkerSetup } from './worker-start-structured-setup-gate'

function residualWorkerEffects(effects: WorkerEffect[]): WorkerEffect[] {
  // 'reused_agent_terminal' is the retired verb agent-first creation used for its own agent
  // terminal; rows persisted before the rename still carry it.
  return effects.filter(
    (effect) => effect.action?.startsWith('created') || effect.action === 'reused_agent_terminal'
  )
}

export type WorkerSetupStageArgs = {
  db: OrchestrationDb
  dispatchId: string
  worktreeId: string
  terminalHandle: string
  setup: WorkerSetupReceipt
  effects: WorkerEffect[]
}

export async function waitForWorkerSetupBeforeLaunch(
  args: Omit<WorkerSetupStageArgs, 'terminalHandle'> & {
    workspaceCreation: Parameters<typeof watchStructuredWorkerSetup>[0]['workspaceCreation']
    timeoutMs: number
  }
): Promise<void> {
  const { setup, effects, db, dispatchId, worktreeId, timeoutMs } = args
  if (setup.state === 'skipped' || setup.state === 'not_configured') {
    return
  }
  const record = () =>
    db.workerStages.recordWorkerStage({
      dispatchId,
      stage: 'setup',
      worktreeId,
      setupState: setup.state,
      effects,
      residualResources: residualWorkerEffects(effects)
    })
  record()
  const watch = watchStructuredWorkerSetup({ ...args, requireMarker: true })
  if (!watch) {
    throw new Error(
      setup.state === 'spawn_failed'
        ? 'Setup terminal failed to start. No agent was launched.'
        : 'Orca could not observe Setup. No agent was launched.'
    )
  }
  try {
    const wait = await watch.within(timeoutMs)
    if (wait.status === 'timeout') {
      throw new Error(
        `Setup timed out after ${timeoutMs} ms. The hook may still be running. No agent was launched.`
      )
    }
    applyWaitForSetupOutcome(setup, effects, wait)
    if (db.workerDispatches.getWorkerDispatch(dispatchId)?.state !== 'starting') {
      throw new Error('The worker stopped during Setup.')
    }
    record()
    if (!wait.satisfied) {
      throw new Error(
        wait.status === 'unobserved'
          ? `Orca lost sight of Setup (${wait.reason}). No agent was launched.`
          : 'Setup failed. No agent was launched.'
      )
    }
  } finally {
    watch.dispose()
  }
}

export function persistWorkerReadinessStage(args: WorkerSetupStageArgs): void {
  args.db.workerStages.recordWorkerStage({
    dispatchId: args.dispatchId,
    stage: 'terminal_readying',
    worktreeId: args.worktreeId,
    terminalHandle: args.terminalHandle,
    setupState: args.setup.state,
    effects: args.effects,
    residualResources: residualWorkerEffects(args.effects)
  })
}

export function persistGatedSetupSpawnFailure(args: WorkerSetupStageArgs): boolean {
  if (args.setup.startupPolicy !== 'wait-for-setup' || args.setup.state !== 'spawn_failed') {
    return false
  }
  args.db.workerStages.recordWorkerStage({
    dispatchId: args.dispatchId,
    stage: 'setup_start',
    worktreeId: args.worktreeId,
    terminalHandle: args.terminalHandle,
    setupState: args.setup.state,
    effects: args.effects,
    residualResources: residualWorkerEffects(args.effects)
  })
  return true
}

export function persistWorkerSetupWaitOutcome(
  args: WorkerSetupStageArgs & { wait: { satisfied: boolean; status: string } }
): void {
  applyWaitForSetupOutcome(args.setup, args.effects, args.wait)
  if (args.setup.startupPolicy !== 'wait-for-setup') {
    return
  }
  args.db.workerStages.recordWorkerStage({
    dispatchId: args.dispatchId,
    stage: args.setup.state === 'failed' ? 'setup_failed' : 'setup_settled',
    worktreeId: args.worktreeId,
    terminalHandle: args.terminalHandle,
    setupState: args.setup.state,
    effects: args.effects,
    residualResources: residualWorkerEffects(args.effects)
  })
}
