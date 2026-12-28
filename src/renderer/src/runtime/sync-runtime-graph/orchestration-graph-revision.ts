import type { AppState } from '@/store/types'
import { graphState } from './graph-state'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { RuntimeSyncWindowGraphResult } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { noteWorktreeLifecycleChanged } from '../agent-orchestration/worktree-lifecycle-sync'

type Contexts = AppState['runtimeAgentOrchestrationByPaneKey']

/** The map main last sent and its revision; a local edit to the map voids it. */
let applied: { revision: number; contexts: Contexts } | null = null

export function resetAppliedOrchestrationRevision(): void {
  applied = null
}

export function appliedOrchestrationRevision(state: AppState): number | undefined {
  return applied && applied.contexts === state.runtimeAgentOrchestrationByPaneKey
    ? applied.revision
    : undefined
}

/** An unchanged reply still re-applies the held map, merging it into status rows that arrived since. */
export function applyOrchestrationReply(
  current: AppState | null | undefined,
  sent: AppState,
  base: number | undefined,
  result: RuntimeSyncWindowGraphResult | undefined
): void {
  const revision = result?.agentOrchestrationRevision
  const unchanged = revision !== undefined && revision === base
  const held = current?.runtimeAgentOrchestrationByPaneKey
  current?.setRuntimeAgentOrchestrationByPaneKey?.(
    unchanged && held ? held : (result?.agentOrchestrationByPaneKey ?? {})
  )
  if (!unchanged && revision !== undefined) {
    noteWorktreeLifecycleChanged(LOCAL_EXECUTION_HOST_ID)
  }
  const contexts = graphState.getStoreState?.()?.runtimeAgentOrchestrationByPaneKey
  applied =
    revision !== undefined &&
    contexts &&
    (!unchanged || held === sent.runtimeAgentOrchestrationByPaneKey)
      ? { revision, contexts }
      : null
}
