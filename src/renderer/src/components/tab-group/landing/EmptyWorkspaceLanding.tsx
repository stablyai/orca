import { Suspense, useDeferredValue, useState, useSyncExternalStore } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useAppStoreEntry, useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { hasStructuredAgentLaunchInWorktree } from '@/lib/agent-session/launch/structured-agent-session-launch-status'
import { subscribeStructuredAgentLaunchStatus } from '@/lib/agent-session/launch/structured-agent-session-launch-state-store'
import {
  isWorkspaceSurfaceLoading,
  subscribeWorkspaceSurfaceLoading
} from '@/lib/workspace/activation/initial-surface/empty-workspace-default-surface-claims'
import { findPendingWorktreeCreationId } from '@/lib/workspace/creation/pending-worktree-creation'
import {
  isBotWindow,
  isTabWindow,
  isWorkspaceOwnedByThisWindow,
  useWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { workspaceOwnerHostId } from '@/lib/workspace/ownership/workspace-row-owner-host'
import { useClientHostedBrowserRows } from '@/runtime/browser/client-hosting/client-hosted-browser-row-state'
import {
  hasHostSessionMirrorHydrated,
  subscribeHostSessionMirrorHydration
} from '@/runtime/web-session-tabs-sync/hydration/host-session-mirror-hydration'
import { isWebRuntimeInitialTerminalBootstrapInFlight } from '@/runtime/web-session-tabs-sync/initial-terminal/web-runtime-initial-terminal-bootstrap'
import { useWslHostReadOutage } from '../../wsl-host-stopped/use-stopped-wsl-host'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { isPersonWorkspaceKey } from '../../../../../shared/workspace/identity/person-workspace-key'

const EmptyWorkspaceComposer = lazyWithRetry(() =>
  import('./EmptyWorkspaceComposer').then(({ EmptyWorkspaceComposer }) => ({
    default: EmptyWorkspaceComposer
  }))
)

type LandingProps = { worktreeId: string; groupId: string }

function subscribeToLaunches(notify: () => void): () => void {
  const offSurface = subscribeWorkspaceSurfaceLoading(notify)
  const offChat = subscribeStructuredAgentLaunchStatus(notify)
  return () => {
    offSurface()
    offChat()
  }
}

function WorkspaceComposerSlot({
  worktreeId,
  groupId,
  environmentId
}: LandingProps & { environmentId: string | null }): React.JSX.Element | null {
  const [shown, setShown] = useState(false)
  const idle = useSyncExternalStore(
    subscribeToLaunches,
    () =>
      shown ||
      (!isWorkspaceSurfaceLoading(worktreeId) &&
        !hasStructuredAgentLaunchInWorktree(worktreeId) &&
        (!environmentId ||
          !isWebRuntimeInitialTerminalBootstrapInFlight(environmentId, worktreeId)))
  )
  // Let startup effects claim the first surface. Once shown, keep the draft through its own launch.
  const ready = useDeferredValue(idle, false)
  if (!shown && idle && ready) {
    setShown(true)
  }
  return shown ? (
    <Suspense fallback={null}>
      <EmptyWorkspaceComposer worktreeId={worktreeId} groupId={groupId} />
    </Suspense>
  ) : null
}

export function EmptyWorkspaceLanding({
  worktreeId,
  groupId
}: LandingProps): React.JSX.Element | null {
  const active = useAppStoreFields(
    [
      'activeView',
      'activeWorktreeId',
      'workspaceSessionReady',
      'terminalStartupRestorationReady',
      'activePendingCreationId',
      'pendingWorktreeCreations',
      'pendingReconnectWorktreeIds',
      'activeTabId',
      'activeBrowserTabId',
      'activeFileId'
    ],
    (state) =>
      state.activeView === 'terminal' &&
      state.activeWorktreeId === worktreeId &&
      state.workspaceSessionReady &&
      state.terminalStartupRestorationReady &&
      !state.activePendingCreationId &&
      !findPendingWorktreeCreationId(state.pendingWorktreeCreations, worktreeId) &&
      !state.pendingReconnectWorktreeIds.includes(worktreeId) &&
      !state.activeTabId &&
      !state.activeBrowserTabId &&
      !state.activeFileId
  )
  const activeGroupId = useAppStoreEntry('activeGroupIdByWorktree', worktreeId)
  const groups = useAppStoreEntry('groupsByWorktree', worktreeId)
  const unified = useAppStoreEntry('unifiedTabsByWorktree', worktreeId)
  const terminals = useAppStoreEntry('tabsByWorktree', worktreeId)
  const browsers = useAppStoreEntry('browserTabsByWorktree', worktreeId)
  const hasFiles = useAppStoreKey('openFiles', (files) =>
    files.some((file) => file.worktreeId === worktreeId)
  )
  const clientBrowsers = useClientHostedBrowserRows(worktreeId)
  const ownership = useWindowOwnershipSnapshot()
  const hostId = useAppStoreFields(
    ['activeWorkspaceExecutionHostId', 'repos', 'folderWorkspaces', 'projectGroups'],
    (state) => state.activeWorkspaceExecutionHostId ?? workspaceOwnerHostId(state, worktreeId)
  )
  const host = parseExecutionHostId(hostId)
  const environmentId = host?.kind === 'runtime' ? host.environmentId : null
  const mirrored = useSyncExternalStore(
    subscribeHostSessionMirrorHydration,
    () => !environmentId || hasHostSessionMirrorHydrated(environmentId, worktreeId)
  )
  const outage = useWslHostReadOutage(worktreeId)
  if (
    !active ||
    !mirrored ||
    outage ||
    worktreeId === FLOATING_TERMINAL_WORKTREE_ID ||
    isPersonWorkspaceKey(worktreeId) ||
    isBotWindow() ||
    isTabWindow() ||
    !isWorkspaceOwnedByThisWindow(worktreeId, hostId, ownership) ||
    (activeGroupId && activeGroupId !== groupId) ||
    groups?.length !== 1 ||
    groups[0].id !== groupId ||
    groups[0].activeTabId ||
    unified?.length ||
    terminals?.length ||
    browsers?.length ||
    clientBrowsers.length ||
    hasFiles
  ) {
    return null
  }
  return (
    <WorkspaceComposerSlot
      key={hostId}
      worktreeId={worktreeId}
      groupId={groupId}
      environmentId={environmentId}
    />
  )
}
