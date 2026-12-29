import { useMemo, useSyncExternalStore } from 'react'
import { parseAgentStatusPaneIdentity } from '#shared/agent-status/identity/agent-status-worktree-attribution'
import {
  getSshTargetIdForExecutionHost,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { runtimeHostConnectionStateForEntry } from '#shared/remote-runtime/host-status/runtime-host-connection-state'
import { composeWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import { resolveOwner } from '@/lib/workspace/ownership/resolve-owner'
import {
  currentWindowKey,
  getWindowOwnershipSnapshot,
  hasWindowOwnershipSnapshotHydrated,
  isTabOwnedByThisWindow,
  ownerWindowKeyOfAgentSession,
  subscribeWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import {
  hasHostSessionMirrorHydrated,
  subscribeHostSessionMirrorHydration
} from '@/runtime/web-session-tabs-sync/hydration/host-session-mirror-hydration'
import { useShallow } from '@/store/shallow'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { selectRuntimeAwareSshStatus } from '@/store/slices/ssh/runtime-environment-ssh-selectors'
import { getTerminalTabOwners } from '@/store/terminals/ownership/terminal-tab-owner-index'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import type { ActivityThreadSnapshot } from '@/components/activity/threads/activity-thread-projection'
import type { SidebarThread } from './thread-record'
import type { useClosedThreads } from './use-closed-threads'

type Closed = ReturnType<typeof useClosedThreads>
type Store = ActivityThreadSnapshot['storeData']
const skip = () => () => {}

function readOwnership() {
  const bridge =
    typeof window !== 'undefined' && typeof window.api?.ownership?.onChanged === 'function'
  return bridge && !hasWindowOwnershipSnapshotHydrated() ? null : getWindowOwnershipSnapshot()
}

function useOpenThreadTabs(enabled: boolean, { tabsByWorktree, activityTabs }: Store) {
  const tabs = useMemo(() => {
    const open = new Set<string>()
    if (enabled) {
      const unified = new Set<string>()
      for (const bucket of Object.values(activityTabs)) {
        for (const tab of bucket) {
          const id = `${tab.worktreeId}\0${tab.contentType}\0${tab.entityId}`
          unified.add(id)
          open.add(`${tab.executionHostId ?? ''}\0${id}`)
        }
      }
      // Terminal inventory can arrive before the unified tab that names its host.
      for (const [tabId, workspace] of getTerminalTabOwners(tabsByWorktree)) {
        const id = `${workspace}\0terminal\0${tabId}`
        if (!unified.has(id)) {
          open.add(`\0${id}`)
        }
      }
    }
    return open
  }, [enabled, tabsByWorktree, activityTabs])
  return useShallow((keys: Set<string>) => keys)(tabs)
}

function useReadyWorkspaces(enabled: boolean, closed: Closed, statuses: RuntimeStatuses) {
  const connections = useAppStoreFieldsWhen(
    enabled,
    [
      'repos',
      'worktreesByRepo',
      'detectedWorktreesByRepo',
      'runtimeEnvironments',
      'projectGroups',
      'folderWorkspaces',
      'sshConnectionStates',
      'sshStateByEnvironment'
    ],
    (state) => state,
    null
  )
  const routes = useMemo(() => {
    const workspaces = new Map<
      string,
      {
        environmentId: string | null
        workspace: string
        target: string | null
        alias: ExecutionHostId
      }
    >()
    if (connections) {
      for (const { saved, worktree } of [...closed.threads, ...closed.doneThreads]) {
        if (!saved || saved.pendingClose) {
          continue
        }
        const { host, workspace } = saved
        const key = composeWorktreeHostIdentity(host, workspace)
        if (workspaces.has(key)) {
          continue
        }
        const route = resolveOwner(connections, { workspaceId: workspace, hostId: host })
        if (route.kind !== 'resolved') {
          continue
        }
        const { endpoint, at } = route.owner
        const environmentId = endpoint.kind === 'environment' ? endpoint.environmentId : null
        if (
          worktree.runtimeOwnerEnvironmentId &&
          worktree.runtimeOwnerEnvironmentId !== environmentId
        ) {
          continue
        }
        // The HUB mirrors the physical SSH host's tabs under its own runtime ID.
        const runtime = environmentId && toRuntimeExecutionHostId(environmentId)
        const alias = runtime && runtime !== host ? runtime : at === 'local' ? host : at
        workspaces.set(key, {
          environmentId,
          workspace,
          target: getSshTargetIdForExecutionHost(at),
          alias
        })
      }
    }
    return workspaces
  }, [connections, closed])
  // A reconnect invalidates the previous inventory, even if no tab changes on resync.
  const read = useShallow(() => {
    const ready = new Map<string, ExecutionHostId>()
    for (const [key, route] of routes) {
      const { environmentId, workspace, target, alias } = route
      if (
        (!environmentId ||
          (runtimeHostConnectionStateForEntry(statuses.get(environmentId)) === 'connected' &&
            hasHostSessionMirrorHydrated(environmentId, workspace))) &&
        (!target ||
          (connections &&
            selectRuntimeAwareSshStatus(connections, statuses, environmentId, target) ===
              'connected'))
      ) {
        ready.set(key, alias)
      }
    }
    return ready
  })
  return useSyncExternalStore(routes.size ? subscribeHostSessionMirrorHydration : skip, () =>
    read(undefined)
  )
}

/** Only regroup history for display. The live index and the saved completion choices stay intact. */
export function useClosedThreadDisplay(
  closed: Closed,
  store: Store,
  statuses: RuntimeStatuses,
  visible = true
) {
  const enabled = useAppStoreFieldsWhen(
    visible,
    ['settings', 'workspaceSessionReady', 'hydrationSucceeded', 'terminalStartupRestorationReady'],
    (s) =>
      s.settings?.threadRowDisplay?.showClosedThreads === false &&
      s.workspaceSessionReady &&
      s.hydrationSucceeded &&
      s.terminalStartupRestorationReady,
    false
  )
  const ownership = useSyncExternalStore(
    enabled ? subscribeWindowOwnershipSnapshot : skip,
    readOwnership
  )
  const hide = enabled && !!ownership
  const open = useOpenThreadTabs(hide, store)
  const ready = useReadyWorkspaces(hide, closed, statuses)
  return useMemo(() => {
    if (!hide) {
      return { threads: closed.threads, doneThreads: closed.doneThreads, isClosed: () => false }
    }
    const isClosed = (thread: SidebarThread) => {
      const row = thread.saved
      if (!row || row.pendingClose) {
        return false
      }
      const { host, workspace, chat } = row
      const alias = ready.get(composeWorktreeHostIdentity(host, workspace))
      if (!alias) {
        return false
      }
      const id = chat ?? parseAgentStatusPaneIdentity(row.pane)?.tabId
      const key = `${workspace}\0${chat ? 'agent-session' : 'terminal'}\0${id}`
      if (
        !id ||
        open.has(`${host}\0${key}`) ||
        open.has(`${alias}\0${key}`) ||
        open.has(`\0${key}`)
      ) {
        return false
      }
      const owns = (owner: ExecutionHostId) =>
        chat
          ? ownerWindowKeyOfAgentSession(workspace, chat, owner, ownership) === currentWindowKey()
          : isTabOwnedByThisWindow(workspace, id, owner, ownership)
      return owns(host) && (host === alias || owns(alias))
    }
    const threads: SidebarThread[] = []
    const doneThreads = [...closed.doneThreads]
    for (const thread of closed.threads) {
      const list = isClosed(thread) ? doneThreads : threads
      list.push(thread)
    }
    return { threads, doneThreads, isClosed }
  }, [closed, hide, ownership, ready, open])
}
