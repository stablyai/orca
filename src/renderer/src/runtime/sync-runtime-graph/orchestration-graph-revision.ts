import { applyAgentOrchestrationDelta } from '#shared/orchestration/agent-orchestration-publication-delta'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { AppState } from '@/store/types'
import { graphState } from './graph-state'
import type { RuntimeSyncWindowGraphResult } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'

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

/** Applies a window-graph orchestration reply; returns true if a delta needs a full resync. */
export function applyOrchestrationReply(
  current: AppState | null | undefined,
  sent: AppState,
  base: number | undefined,
  result: RuntimeSyncWindowGraphResult | undefined
): boolean {
  if (!current) {
    applied = null
    return false
  }
  const revision = result?.agentOrchestrationRevision
  const held = current.runtimeAgentOrchestrationByPaneKey
  const delta = result?.agentOrchestrationDelta
  if (delta) {
    const patched =
      applied && held === applied.contexts
        ? applyAgentOrchestrationDelta(held, applied.revision, delta)
        : null
    if (!patched) {
      applied = null
      return true
    }
    current.setRuntimeAgentOrchestrationByPaneKey?.(patched.contexts, LOCAL_EXECUTION_HOST_ID, {
      base: held,
      changedKeys: patched.changedKeys
    })
    const contexts = graphState.getStoreState?.()?.runtimeAgentOrchestrationByPaneKey
    applied = contexts ? { revision: delta.revision, contexts } : null
    return false
  }
  const unchanged = revision !== undefined && revision === base
  current.setRuntimeAgentOrchestrationByPaneKey?.(
    unchanged ? held : (result?.agentOrchestrationByPaneKey ?? {})
  )
  const contexts = graphState.getStoreState?.()?.runtimeAgentOrchestrationByPaneKey
  applied =
    revision !== undefined &&
    contexts &&
    (!unchanged || held === sent.runtimeAgentOrchestrationByPaneKey)
      ? { revision, contexts }
      : null
  return false
}
