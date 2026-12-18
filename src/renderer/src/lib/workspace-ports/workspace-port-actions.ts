import { portSystemBrowserOpener } from './server-port-forward-open'
import { readRuntimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { translate } from '@/i18n/i18n'
import {
  getRuntimeTargetHostId,
  ipcOrRuntimeTargetForHostId,
  runtimeTargetEnvironmentId
} from '@/runtime/rpc/targets/runtime-client-target'
import type { UiActivateWorktreePayload } from '../../../../preload/api/window-ui/ui-activate-worktree-payload'
import { appStoreActions } from '@/store/actions'
import { afterPendingEntityTabs } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { waitForWorkspaceSessionReady } from '@/lib/workspace/activation/worktree-agent-activation-gate'
import {
  isCurrentTabWindowWorkspace,
  isWorkspaceOwnedByThisWindow,
  workspaceRefForRenderer
} from '@/lib/workspace/ownership/window-ownership-client'
import { workspaceForExternalPort } from './workspace-port-hosts'
import {
  activateAndRevealWorkspace,
  activateAndRevealWorkspaceWithOutcome
} from '@/lib/workspace/activation/worktree-activation'
import { workspaceNavigationRequested } from '@/lib/workspace/activation/worktree-activation-outcome'
import type { WorkspacePortGroup } from './workspace-port-groups'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { startWorkspacePortScan } from './workspace-port-scan-requests'
import {
  publishWorkspacePortScanForHost,
  type WorkspacePortScanPublisher
} from './workspace-port-scan-refresh'
import { browserUrlForPort } from './workspace-port-urls'
import { BROWSER_SCREENCAST_RUNTIME_CAPABILITY } from '../../../../shared/browser/runtime/browser-runtime-capabilities'
import { canOpenWorkspaceBrowserTabOnRuntime } from '@/lib/browser/workspace/workspace-browser-route-eligibility'
import { openWorkspaceBrowserTab } from '@/lib/browser/workspace/workspace-browser-tab-open'
import { useAppStore } from '@/store/index'
import { openWorkspacePortInStreamedBrowser } from './workspace-port-remote-browser-open'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  WorkspacePort,
  WorkspacePortKillResult,
  WorkspacePortScanResult
} from '../../../../shared/workspace/ports/workspace-ports'
import type { LocalhostWorktreeLabelRoute } from '../../../../shared/workspace/ports/localhost-worktree-labels'

const WORKSPACE_PORT_STOP_SETTLE_MS = 500
function workspacePortTargetUnavailableReason(): string {
  return translate(
    'auto.lib.workspacePorts.targetUnavailable',
    'Workspace ports are unavailable for this execution host.'
  )
}

export function canStopWorkspacePort(
  port: WorkspacePort
): port is WorkspacePort & { kind: 'workspace'; pid: number } {
  return port.kind === 'workspace' && Boolean(port.pid) && port.processName !== 'Electron'
}

type BrowserTabCreator = typeof appStoreActions.createBrowserTab
type RemoteBrowserPageHandleSetter = typeof appStoreActions.setRemoteBrowserPageHandle
type WorkspacePortScanRefreshingSetter = ReturnType<
  typeof useAppStore.getState
>['setWorkspacePortScanRefreshing']

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms))
}

export function goToWorkspacePortOwner(group: WorkspacePortGroup): boolean {
  return workspaceNavigationRequested(
    activateAndRevealWorkspaceWithOutcome(group.worktreeId, {
      executionHostId: getRuntimeTargetHostId(group.runtimeTarget)
    })
  )
}

/** The URL a port opens at: its labelled localhost name when one is set up locally, else its raw URL. */
export async function resolveWorkspacePortBrowserUrl(args: {
  port: WorkspacePort
  runtimeTarget: RuntimeClientTarget
  localhostLabelRoute?: LocalhostWorktreeLabelRoute | null
}): Promise<string> {
  const rawUrl = browserUrlForPort(args.port)
  if (args.runtimeTarget.kind !== 'local' || !args.localhostLabelRoute) {
    return rawUrl
  }
  try {
    return (await window.api.localhostWorktreeLabels.register(args.localhostLabelRoute)).url
  } catch {
    return rawUrl
  }
}

// Why: servers without a browser engine (managed SSH, desktop-hosted pages) open links here; ports must too.
function opensRuntimePortOnThisDesktop(worktreeId: string, environmentId: string): boolean {
  const state = useAppStore.getState()
  const capabilities = readRuntimeHostStatusEntry(environmentId)?.status?.capabilities
  return (
    !capabilities?.includes(BROWSER_SCREENCAST_RUNTIME_CAPABILITY) &&
    canOpenWorkspaceBrowserTabOnRuntime(state, worktreeId, environmentId)
  )
}

export async function openWorkspacePortInBrowser(args: {
  port: WorkspacePort
  runtimeTarget: RuntimeClientTarget | null
  createBrowserTab: BrowserTabCreator
  setRemoteBrowserPageHandle: RemoteBrowserPageHandleSetter
  openInOrcaBrowser?: boolean
  localhostLabelRoute?: LocalhostWorktreeLabelRoute | null
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!args.runtimeTarget) {
    return { ok: false, reason: workspacePortTargetUnavailableReason() }
  }
  const url = await resolveWorkspacePortBrowserUrl({
    port: args.port,
    runtimeTarget: args.runtimeTarget,
    localhostLabelRoute: args.localhostLabelRoute
  })
  const openInSystemBrowser =
    args.openInOrcaBrowser === false
      ? portSystemBrowserOpener(
          url,
          args.runtimeTarget,
          args.port.kind === 'workspace' ? args.port.owner.worktreeId : null
        )
      : null
  if (openInSystemBrowser) {
    try {
      await openInSystemBrowser()
      return { ok: true }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { ok: false, reason: message || 'Failed to open system browser.' }
    }
  }

  const executionHostId = getRuntimeTargetHostId(args.runtimeTarget)
  const worktreeId =
    args.port.kind === 'workspace'
      ? args.port.owner.worktreeId
      : workspaceForExternalPort(useAppStore.getState(), executionHostId)
  if (!worktreeId) {
    return { ok: false, reason: workspacePortTargetUnavailableReason() }
  }
  if (
    !isWorkspaceOwnedByThisWindow(worktreeId, executionHostId) &&
    !isCurrentTabWindowWorkspace(worktreeId, executionHostId)
  ) {
    const ref = workspaceRefForRenderer(worktreeId, executionHostId)
    const delivered =
      ref.hostId === executionHostId &&
      (await window.api.ownership?.select(ref, { focus: true, portUrl: url }).catch(() => null))
    return delivered && delivered.ok
      ? { ok: true }
      : { ok: false, reason: workspacePortTargetUnavailableReason() }
  }
  return openResolvedPort(worktreeId, url, { ...args, runtimeTarget: args.runtimeTarget }, false)
}

export async function openRoutedWorkspacePort(
  request: UiActivateWorktreePayload
): Promise<boolean> {
  const { worktreeId, executionHostId, repoId, portUrl } = request
  const runtimeTarget = ipcOrRuntimeTargetForHostId(executionHostId)
  if (
    !portUrl ||
    !runtimeTarget ||
    getRuntimeTargetHostId(runtimeTarget) !== executionHostId ||
    !(await waitForWorkspaceSessionReady())
  ) {
    return false
  }
  if (!appStoreActions.getKnownWorktreeById(worktreeId, executionHostId)) {
    await (repoId
      ? appStoreActions.fetchWorktrees(repoId, { executionHostId })
      : appStoreActions.fetchFolderWorkspaces({
          runtimeEnvironmentId: runtimeTargetEnvironmentId(runtimeTarget)
        }))
  }
  if (!isWorkspaceOwnedByThisWindow(worktreeId, executionHostId)) {
    return false
  }
  const { createBrowserTab, setRemoteBrowserPageHandle } = appStoreActions
  const args = { runtimeTarget, createBrowserTab, setRemoteBrowserPageHandle }
  return (await openResolvedPort(worktreeId, portUrl, args, true)).ok
}

async function openResolvedPort(
  worktreeId: string,
  url: string,
  args: {
    runtimeTarget: RuntimeClientTarget
    createBrowserTab: BrowserTabCreator
    setRemoteBrowserPageHandle: RemoteBrowserPageHandleSetter
  },
  fromOwnerRouting: boolean
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const executionHostId = getRuntimeTargetHostId(args.runtimeTarget)
  // The browser itself supplies the initial surface, so activation must not spawn a shell.
  const activation = { executionHostId, providesInitialSurface: true, fromOwnerRouting }
  if (!activateAndRevealWorkspace(worktreeId, activation)) {
    return { ok: false, reason: workspacePortTargetUnavailableReason() }
  }
  if (args.runtimeTarget.kind === 'environment') {
    try {
      if (opensRuntimePortOnThisDesktop(worktreeId, args.runtimeTarget.environmentId)) {
        await openWorkspaceBrowserTab({
          workspaceId: worktreeId,
          url,
          intent: { kind: 'url' },
          expectedRuntimeEnvironmentId: args.runtimeTarget.environmentId
        })
        return { ok: true }
      }
      await openWorkspacePortInStreamedBrowser({
        environmentId: args.runtimeTarget.environmentId,
        worktreeId,
        url,
        createBrowserTab: args.createBrowserTab,
        setRemoteBrowserPageHandle: args.setRemoteBrowserPageHandle
      })
      return { ok: true }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { ok: false, reason: message || 'Failed to open remote browser.' }
    }
  }
  try {
    const tab = args.createBrowserTab(worktreeId, url, { activate: true, executionHostId })
    if (fromOwnerRouting) {
      await new Promise<void>((resolve) => afterPendingEntityTabs(worktreeId, tab.id, resolve))
      if (!useAppStore.getState().browserPagesByWorkspace[tab.id]?.length) {
        return { ok: false, reason: workspacePortTargetUnavailableReason() }
      }
    }
    return { ok: true }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, reason: message || 'Failed to open browser.' }
  }
}

/** Re-scans one host after a port stop (immediately, then settled) and republishes the aggregate. */
export async function refreshWorkspacePortScanAfterStop(
  args: WorkspacePortScanPublisher & {
    runtimeTarget: RuntimeClientTarget | null
    setWorkspacePortScanRefreshing: WorkspacePortScanRefreshingSetter
  }
): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!args.runtimeTarget) {
    return { ok: false, reason: workspacePortTargetUnavailableReason() }
  }
  const first = startWorkspacePortScan(args.runtimeTarget, { fresh: true, holdUntilSettled: true })
  if (!first) {
    return { ok: true }
  }
  args.setWorkspacePortScanRefreshing(true)
  try {
    let firstScan: WorkspacePortScanResult
    try {
      firstScan = await first.result
    } catch (error) {
      if (!first.isCurrent()) {
        return { ok: true }
      }
      const message = error instanceof Error ? error.message : String(error)
      return {
        ok: false,
        reason:
          message ||
          translate(
            'auto.components.right.sidebar.PortsPanel.740aca88ab',
            'Workspace port scan failed.'
          )
      }
    }
    publishWorkspacePortScanForHost({ ...args, request: first, scan: firstScan })

    // SIGTERM can leave listeners briefly visible; rescan after settling. Ignore refresh failure because the first scan already updated UI and stop succeeded.
    await delay(WORKSPACE_PORT_STOP_SETTLE_MS)
    if (!first.isCurrent()) {
      return { ok: true }
    }
    const settled = startWorkspacePortScan(args.runtimeTarget, { fresh: true })
    if (settled) {
      try {
        publishWorkspacePortScanForHost({ ...args, request: settled, scan: await settled.result })
      } catch {
        // The first scan already updated the UI.
      }
    }
    return { ok: true }
  } finally {
    first.release()
    args.setWorkspacePortScanRefreshing(false)
  }
}

export async function killWorkspacePortForTarget(
  target: RuntimeClientTarget | null,
  args: { repoId: string; pid: number; port: number }
): Promise<WorkspacePortKillResult> {
  if (!target) {
    return { ok: false, reason: workspacePortTargetUnavailableReason() }
  }
  if (target.kind === 'local') {
    return window.api.workspacePorts.kill(args)
  }
  try {
    return await callRuntimeRpc<WorkspacePortKillResult>(target, 'workspacePorts.kill', args, {
      timeoutMs: 15_000
    })
  } catch (error) {
    if (error instanceof RuntimeRpcCallError && error.code === 'method_not_found') {
      return {
        ok: false,
        reason: 'The connected runtime does not support workspace port management yet.'
      }
    }
    throw error
  }
}
