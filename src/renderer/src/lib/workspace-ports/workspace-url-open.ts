import { translate } from '@/i18n/i18n'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import { useAppStore } from '@/store/index'
import { readRuntimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { canOpenWorkspaceBrowserTabOnRuntime } from '@/lib/browser/workspace/workspace-browser-route-eligibility'
import { openWorkspaceBrowserTab } from '@/lib/browser/workspace/workspace-browser-tab-open'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { BROWSER_SCREENCAST_RUNTIME_CAPABILITY } from '../../../../shared/browser/runtime/browser-runtime-capabilities'
import { portSystemBrowserOpener } from './server-port-forward-open'
import { openWorkspacePortInStreamedBrowser } from './workspace-port-remote-browser-open'

type BrowserTabCreator = ReturnType<typeof useAppStore.getState>['createBrowserTab']
type RemoteBrowserPageHandleSetter = ReturnType<
  typeof useAppStore.getState
>['setRemoteBrowserPageHandle']

export function workspacePortTargetUnavailableReason(): string {
  return translate(
    'auto.lib.workspacePorts.targetUnavailable',
    'Workspace ports are unavailable for this execution host.'
  )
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

/** Opens a URL in the system browser or the workspace's Orca browser (remote hosts included). */
export async function openUrlInWorkspaceBrowser(args: {
  url: string
  worktreeId: string | null
  runtimeTarget: RuntimeClientTarget | null
  createBrowserTab: BrowserTabCreator
  setRemoteBrowserPageHandle: RemoteBrowserPageHandleSetter
  openInOrcaBrowser?: boolean
  /** Workspace the URL's port belongs to for system-browser forwarding; null for a server's own listeners. Defaults to `worktreeId`. */
  portOwnerWorktreeId?: string | null
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!args.runtimeTarget) {
    return { ok: false, reason: workspacePortTargetUnavailableReason() }
  }
  const { url, worktreeId } = args
  const openInSystemBrowser =
    args.openInOrcaBrowser === false
      ? portSystemBrowserOpener(
          url,
          args.runtimeTarget,
          args.portOwnerWorktreeId === undefined ? worktreeId : args.portOwnerWorktreeId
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

  if (!worktreeId) {
    return { ok: false, reason: 'No workspace selected for the browser.' }
  }
  // The browser is this navigation’s surface; never add an unrequested shell after the last terminal was closed.
  activateAndRevealWorktree(worktreeId, { providesInitialSurface: true })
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
    args.createBrowserTab(worktreeId, url, { activate: true })
    return { ok: true }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, reason: message || 'Failed to open browser.' }
  }
}
