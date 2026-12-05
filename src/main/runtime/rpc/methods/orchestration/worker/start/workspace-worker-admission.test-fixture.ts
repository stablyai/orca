import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import type { AgentLaunchModeReceipt } from '../../../../../../../shared/agent-launch/contracts/agent-launch-intent'
import { admitLocalWorkspaceWorker } from './local-worker-start-dispatch'
import { createWorkerLaunchReceipt } from './launch/worker-launch-preferences'

const TERMINAL_MODE: AgentLaunchModeReceipt = {
  mode: 'terminal',
  preferred: 'terminal',
  reason: 'user_default',
  detail: 'Use a terminal.'
}

export function admitTestWorker(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  opts: {
    spec: string
    worktree: string
    createsWorktree?: boolean
    resolvedWorktree?: Parameters<typeof admitLocalWorkspaceWorker>[1]['resolvedWorktree']
    creationTarget?: Parameters<typeof admitLocalWorkspaceWorker>[1]['creationTarget']
  }
) {
  const params = {
    from: 'term_coordinator',
    agent: 'codex' as const,
    spec: opts.spec,
    worktree: opts.worktree
  }
  return admitLocalWorkspaceWorker(
    {
      params,
      runtime,
      db,
      bindRun: () => db.getRun('run_legacy_local')!,
      taskDeps: undefined,
      coordinator: null,
      mode: TERMINAL_MODE,
      parentPermission: undefined
    },
    {
      params,
      mode: TERMINAL_MODE,
      requestedWorktree: opts.worktree,
      createsWorktree: opts.createsWorktree ?? Boolean(opts.creationTarget),
      resolvedWorktreeId: opts.resolvedWorktree?.id,
      resolvedWorktree: opts.resolvedWorktree,
      creationTarget: opts.creationTarget,
      agent: 'codex',
      launchReceipt: createWorkerLaunchReceipt({ agent: 'codex' })
    }
  )
}
