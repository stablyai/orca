import type { AppState } from '../../types'
import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { getPairedWebClientEnvironmentId } from '@/app-shell/platform/paired-web-client-host'
import {
  HOST_TERMINAL_SURFACE_SEPARATOR,
  toWebTerminalSurfaceTabId
} from '../../../../../shared/workspace-layout/terminal-surface-id'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'

type DispatchesByTab = Map<string, { leafId: string; producer: ExecutionHostId }[]>
type Contexts = AppState['runtimeAgentOrchestrationByPaneKey']
let dispatchCache:
  | {
      server: ExecutionHostId
      local: Contexts
      remote: AppState['remoteAgentOrchestrationByHost']
      byTab: DispatchesByTab
    }
  | undefined

export function activeDispatchesByTab(state: AppState): {
  server: ExecutionHostId
  byTab: DispatchesByTab
} {
  const { runtimeAgentOrchestrationByPaneKey: local, remoteAgentOrchestrationByHost: remote } =
    state
  const paired = getPairedWebClientEnvironmentId(state)
  const server = paired ? toRuntimeExecutionHostId(paired) : LOCAL_EXECUTION_HOST_ID
  if (
    dispatchCache &&
    dispatchCache.server === server &&
    dispatchCache.local === local &&
    dispatchCache.remote === remote
  ) {
    return dispatchCache
  }
  const byTab: DispatchesByTab = new Map()
  // Retain the producer even when conflicting terminal stamps keep the row out of the sidebar.
  function add(contexts: Contexts, producer: ExecutionHostId): void {
    for (const [key, context] of Object.entries(contexts)) {
      if (context.dispatchStatus !== 'pending' && context.dispatchStatus !== 'dispatched') {
        continue
      }
      const pane = parsePaneKey(key)
      if (!pane) {
        continue
      }
      const tabs =
        producer === LOCAL_EXECUTION_HOST_ID
          ? [pane.tabId]
          : [
              pane.tabId,
              toWebTerminalSurfaceTabId(pane.tabId),
              toWebTerminalSurfaceTabId(pane.tabId + HOST_TERMINAL_SURFACE_SEPARATOR + pane.leafId)
            ]
      for (const tabId of tabs) {
        const list = byTab.get(tabId) ?? []
        list.push({ leafId: pane.leafId, producer })
        byTab.set(tabId, list)
      }
    }
  }
  add(local ?? {}, server)
  for (const [id, contexts] of Object.entries(remote ?? {})) {
    const host = parseExecutionHostId(id)
    if (host?.kind === 'runtime') {
      add(contexts, toRuntimeExecutionHostId(host.environmentId))
    }
  }
  dispatchCache = { server, local, remote, byTab }
  return dispatchCache
}
