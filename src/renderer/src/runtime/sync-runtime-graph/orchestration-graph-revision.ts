import type { AppState } from '@/store/types'
import { graphState } from './graph-state'
import type { RuntimeSyncWindowGraphResult } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'

type Contexts = AppState['runtimeAgentOrchestrationByPaneKey']

/** The map main last sent and its revision; a local edit to the map voids it. */
let applied: { revision: number; contexts: Contexts; parents: Record<string, string> } | null = null

export function resetAppliedOrchestrationRevision(): void {
  applied = null
}

export function appliedOrchestrationRevision(state: AppState): number | undefined {
  return applied &&
    applied.contexts === state.runtimeAgentOrchestrationByPaneKey &&
    applied.parents === state.retainedTerminalParents
    ? applied.revision
    : undefined
}

/** An unchanged reply still re-applies the held map, merging it into status rows that arrived since. */
export function applyOrchestrationReply(
  current: AppState | null | undefined,
  sent: AppState,
  base: number | undefined,
  result:
    | Pick<
        RuntimeSyncWindowGraphResult,
        'agentOrchestrationRevision' | 'agentOrchestrationByPaneKey' | 'retainedTerminalParents'
      >
    | undefined
): void {
  const revision = result?.agentOrchestrationRevision
  const unchanged = revision !== undefined && revision === base
  const held = current?.runtimeAgentOrchestrationByPaneKey
  const parents = current?.retainedTerminalParents
  current?.setRuntimeAgentOrchestrationByPaneKey?.(
    unchanged && held ? held : (result?.agentOrchestrationByPaneKey ?? {}),
    undefined,
    unchanged ? parents : result?.retainedTerminalParents
  )
  const state = graphState.getStoreState?.()
  applied =
    revision !== undefined &&
    state &&
    (!unchanged ||
      (held === sent.runtimeAgentOrchestrationByPaneKey &&
        parents === sent.retainedTerminalParents))
      ? {
          revision,
          contexts: state.runtimeAgentOrchestrationByPaneKey,
          parents: state.retainedTerminalParents
        }
      : null
}
