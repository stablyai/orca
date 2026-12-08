import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../shared/execution-host/execution-host'
import { AgentLaunchTabClosedError } from '../../../../../shared/agent-launch/contracts/agent-launch-tab-closed'
import type { AgentLaunchParams } from '../../../../../shared/rpc-contract/agent-launch/agent-launch-params'
import type { AgentLaunchIntent } from '../../../../../shared/agent-launch/contracts/agent-launch-intent'
import {
  admitLocalWorker,
  localWorkerPolicyEnabled
} from '../../../orchestration/local-worker-policy'
import { worktreeCreateRepoSelector } from '../workspaces/worktree-create-args'
import type { HostLaunchContext } from './agent-launch-host-context'
import type { EarlyAgentLaunchTab } from './agent-launch-tab-publication'

export async function admitAgentLaunchMemory(
  target: AgentLaunchParams['target'],
  intent: AgentLaunchIntent,
  context: HostLaunchContext,
  early: EarlyAgentLaunchTab | null
): Promise<void> {
  if (!localWorkerPolicyEnabled() || intent.reuseTerminal) {
    return
  }
  if (intent.target.kind === 'existing' && intent.target.connectionId) {
    return
  }
  if (target.kind === 'create-worktree') {
    const repo = await context.runtime.showRepo(worktreeCreateRepoSelector(target.create))
    if (getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID) {
      return
    }
  }
  const signals = [context.signal, context.agentLaunchPolicy?.signal].filter(
    (value): value is AbortSignal => value !== undefined
  )
  await admitLocalWorker(
    target.kind !== 'existing' && target.create.setupDecision !== 'skip',
    AbortSignal.any(signals),
    early
      ? () => {
          if (early.closedByUser()) {
            throw new AgentLaunchTabClosedError()
          }
        }
      : undefined
  )
}
