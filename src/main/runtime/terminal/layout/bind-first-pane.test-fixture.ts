// Emulate the PTY host's binding commit before registration.
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { paneSessionPartition } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { reusedTerminalIdUnbinding } from '../../../persistence/loading-store/terminal-bindings/reused-terminal-id-unbind'
import { layoutContainsLeafId } from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RuntimeStore } from '../../construction/runtime-store-contract'

type BoundPane = {
  worktreeId: string
  tabId: string
  leafId: string
  ptyId: string
  viewMode?: 'chat' | 'terminal'
  incarnationId?: string
}

function stampedSession(
  session: WorkspaceSessionState,
  pane: BoundPane,
  incarnationId: string
): WorkspaceSessionState {
  const next = { ...session, ...reusedTerminalIdUnbinding(session, { ...pane, incarnationId }) }
  return {
    ...next,
    terminalPtyIncarnationsByPaneKey: {
      ...next.terminalPtyIncarnationsByPaneKey,
      [`${pane.tabId}:${pane.leafId}`]: incarnationId
    }
  }
}

export function withBoundPane(
  given: WorkspaceSessionState,
  pane: BoundPane
): WorkspaceSessionState {
  const session = pane.incarnationId ? stampedSession(given, pane, pane.incarnationId) : given
  const tabs = session.tabsByWorktree[pane.worktreeId] ?? []
  const hasTab = tabs.some((tab) => tab.id === pane.tabId)
  const layout = session.terminalLayoutsByTabId[pane.tabId]
  const leaf = { type: 'leaf' as const, leafId: pane.leafId }
  const root = !layout?.root
    ? leaf
    : layoutContainsLeafId(layout.root, pane.leafId)
      ? layout.root
      : { type: 'split' as const, direction: 'vertical' as const, first: layout.root, second: leaf }
  return {
    ...session,
    tabsByWorktree: {
      ...session.tabsByWorktree,
      [pane.worktreeId]: hasTab
        ? tabs
        : [
            ...tabs,
            {
              id: pane.tabId,
              ptyId: pane.ptyId,
              worktreeId: pane.worktreeId,
              title: 'Terminal',
              customTitle: null,
              color: null,
              sortOrder: tabs.length,
              createdAt: 1,
              ...(pane.viewMode ? { viewMode: pane.viewMode } : {})
            }
          ]
    },
    terminalLayoutsByTabId: {
      ...session.terminalLayoutsByTabId,
      [pane.tabId]: {
        ...layout,
        activeLeafId: layout?.activeLeafId ?? pane.leafId,
        expandedLeafId: layout?.expandedLeafId ?? null,
        root,
        ptyIdsByLeafId: { ...layout?.ptyIdsByLeafId, [pane.leafId]: pane.ptyId }
      }
    }
  }
}

export function storeOf(runtime: OrcaRuntimeService): RuntimeStore | null {
  return runtime.parts.host.store
}

/** Bind before registration, creating an in-memory session when absent; no-op with the switch off. */
export function bindPaneFirst(
  runtime: OrcaRuntimeService,
  pane: BoundPane,
  hostId = 'local'
): void {
  const store = storeOf(runtime)
  if (!store) {
    throw new Error('bindPaneFirst needs a runtime with a store: main binds panes in its layout')
  }
  const bound = withBoundPane(store.getWorkspaceSession(hostId), pane)
  store.parts.sessionSnapshots.setWorkspaceSession(bound, hostId)
}

/** Main's layout closes a tab, as a close command would; no-op with the switch off. */
export function closeTabFirst(
  runtime: OrcaRuntimeService,
  tab: { worktreeId: string; tabId: string },
  hostId = 'local'
): void {
  const store = storeOf(runtime)
  const session = store?.getWorkspaceSession(hostId)
  if (!store || !session) {
    throw new Error('closeTabFirst needs a pane bindPaneFirst bound')
  }
  const { [tab.tabId]: _left, ...layouts } = session.terminalLayoutsByTabId
  store.parts.sessionSnapshots.setWorkspaceSession(
    {
      ...session,
      tabsByWorktree: {
        ...session.tabsByWorktree,
        [tab.worktreeId]: (session.tabsByWorktree[tab.worktreeId] ?? []).filter(
          (row) => row.id !== tab.tabId
        )
      },
      terminalLayoutsByTabId: layouts
    },
    hostId
  )
}

export function movePaneFirst(
  runtime: OrcaRuntimeService,
  fromTabId: string,
  pane: BoundPane,
  hostId = 'local'
): void {
  closeTabFirst(runtime, { worktreeId: pane.worktreeId, tabId: fromTabId }, hostId)
  bindPaneFirst(runtime, pane, hostId)
}

export function registerBoundPty(
  runtime: OrcaRuntimeService,
  ptyId: string,
  worktreeId: string,
  connectionId: string | null,
  binding: { tabId: string; leafId: string } & Record<string, unknown>,
  isWsl?: boolean
): void {
  const { incarnationId } = binding
  bindPaneFirst(runtime, {
    worktreeId,
    tabId: binding.tabId,
    leafId: binding.leafId,
    ptyId,
    ...(typeof incarnationId === 'string' ? { incarnationId } : {})
  })
  runtime.parts.registry.registerPty(ptyId, worktreeId, connectionId, binding, isWsl)
}

export function committingSpawn<
  Args extends {
    worktreeId?: string
    tabId?: string
    leafId?: string
    connectionId?: string | null
  },
  Result extends { id: string }
>(
  runtime: OrcaRuntimeService,
  spawn: (args: Args) => Promise<Result>,
  hostId?: string
): (args: Args) => Promise<Result> {
  return async (args) => {
    const result = await spawn(args)
    if (args.worktreeId && args.tabId && args.leafId && typeof result?.id === 'string') {
      bindPaneFirst(
        runtime,
        {
          worktreeId: args.worktreeId,
          tabId: args.tabId,
          leafId: args.leafId,
          ptyId: result.id
        },
        hostId ?? paneSessionPartition(args.worktreeId, args.connectionId)
      )
    }
    return result
  }
}
