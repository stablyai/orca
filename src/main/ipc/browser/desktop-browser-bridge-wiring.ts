/** Route eligible SSH hosts through their paired orcad connection to this desktop's browser bridge. */
import { createHash } from 'node:crypto'
import path from 'node:path'
import { app, webContents, type BrowserWindow } from 'electron'
import { DesktopBrowserBridgeHostFiles } from '../../browser/desktop-browser-bridge/desktop-browser-bridge-host-files'
import type { DesktopBrowserBridgeExecutorDeps } from '../../browser/desktop-browser-bridge/desktop-browser-bridge-executor'
import { loadBrowserHub } from '../../browser/hub/browser-hub-loader'
import {
  DesktopBrowserBridgeManager,
  type DesktopBrowserBridgeCandidate,
  type DesktopBrowserBridgeManagerDeps
} from '../../browser/desktop-browser-bridge/desktop-browser-bridge-manager'
import {
  noticeDesktopBrowserBridgeHostControl,
  registerDesktopBrowserBridgeHostControlIpc,
  type DesktopBrowserBridgeHostControlDeps
} from './desktop-browser-bridge-host-control'
import { isHostReachableDocument } from '#shared/browser/client-hosting/desktop-browser-bridge-protocol'

// One per host: creating one sweeps its staging, which live transfers still use.
const hostFilesByEnvironmentId = new Map<string, DesktopBrowserBridgeHostFiles>()
const hostLabelByEnvironmentId = new Map<string, string>()

function hostFilesFor(candidate: DesktopBrowserBridgeCandidate): DesktopBrowserBridgeHostFiles {
  const { environmentId } = candidate
  hostLabelByEnvironmentId.set(environmentId, candidate.hostLabel)
  let files = hostFilesByEnvironmentId.get(candidate.environmentId)
  if (!files) {
    const scope = createHash('sha256').update(candidate.environmentId).digest('hex').slice(0, 16)
    files = new DesktopBrowserBridgeHostFiles({
      stagingRoot: path.join(app.getPath('temp'), 'orca-desktop-browser-bridge-files', scope),
      hostLabel: () => hostLabelByEnvironmentId.get(environmentId) ?? candidate.hostLabel
    })
    hostFilesByEnvironmentId.set(candidate.environmentId, files)
  }
  return files
}

// Commands drive this desktop's browser, so the hub and executor load with the first one.
async function loadBridgeExecution() {
  const [hub, executor, rendererScope, driven] = await Promise.all([
    loadBrowserHub(),
    import('../../browser/desktop-browser-bridge/desktop-browser-bridge-executor'),
    import('../../browser/desktop-browser-bridge/desktop-browser-bridge-renderer-scope'),
    import('../../browser/desktop-browser-bridge/remote-cli-driven-workspaces')
  ])
  return { hub, executor, rendererScope, driven }
}

function log(message: string): void {
  console.info(`[desktop-browser-bridge] ${message}`)
}

export function installDesktopBrowserBridge(options: {
  getMainWindow: () => BrowserWindow | null
  hostControlDeps: () => DesktopBrowserBridgeHostControlDeps
  isRouted(targetId: string): boolean
  sockets: Pick<DesktopBrowserBridgeManagerDeps, 'listCandidates' | 'supportsBridge' | 'subscribe'>
  resolvePage(page: string): Promise<string>
  dispatch: DesktopBrowserBridgeExecutorDeps['dispatch']
}): DesktopBrowserBridgeManager {
  const { getMainWindow, hostControlDeps } = options
  registerDesktopBrowserBridgeHostControlIpc(hostControlDeps)
  return new DesktopBrowserBridgeManager({
    ...options.sockets,
    execute: async (candidate, request, signal, hostRevoked, host) => {
      const { hub, executor, rendererScope, driven } = await loadBridgeExecution()
      const { browserManager } = hub
      return executor.executeDesktopBrowserBridgeRequest(
        request,
        {
          environmentId: candidate.environmentId,
          targetId: candidate.targetId,
          hostLabel: candidate.hostLabel,
          resolveWorkspace: (scope) =>
            rendererScope.rendererResolveRemoteCliWorkspace(getMainWindow, {
              environmentId: candidate.environmentId,
              ...(scope.workspaceId ? { workspaceId: scope.workspaceId } : {}),
              // The renderer knows tabs, not the popups they open.
              ...(scope.page ? { pageId: browserManager.getOwningTabIdForPage(scope.page) } : {})
            }),
          resolvePageAlias: async (page) => {
            if (browserManager.getWorktreeIdForTab(page) !== undefined) {
              return page
            }
            return options.resolvePage(page)
          },
          markWorkspaceDriven: (workspaceId) => {
            driven.markRemoteCliDrivenWorkspace(workspaceId)
            noticeDesktopBrowserBridgeHostControl(candidate, getMainWindow, hostControlDeps())
          },
          isHostBrowsingRouted: () => options.isRouted(candidate.targetId),
          isGuestRoutedThroughHost: (webContentsId) => {
            const guest = webContents.fromId(webContentsId)
            return Boolean(
              guest &&
              !guest.isDestroyed() &&
              hub.localSshBrowserTargetIdForSession(guest.session) === candidate.targetId &&
              isHostReachableDocument(guest.getURL())
            )
          },
          worktreeIdForPage: (browserPageId) =>
            browserManager.getWorktreeIdForTab(browserPageId) ?? null,
          dispatch: options.dispatch,
          hostFiles: hostFilesFor(candidate),
          audit: (entry) => log(`audit ${JSON.stringify(entry)}`)
        },
        signal,
        hostRevoked,
        host
      )
    },
    log
  })
}
