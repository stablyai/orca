import type { RendererStatusPublication } from '../../shared/agent-status/renderer-status-publication'
import { BrowserWindow, ipcMain } from 'electron'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type {
  RuntimeRendererSyncWindowGraph,
  RuntimeStatus,
  RuntimeSyncWindowGraphResult,
  RuntimeTerminalDriverState
} from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeRpcResponse } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { ClientHostedBrowserRowsEvent } from '../../shared/browser/client-hosting/client-hosted-browser-rows'
import { TERMINAL_FIT_RESTORE_DEADLINE_MS } from '../../shared/terminal/viewport/terminal-fit-restore-deadline'
import { DESKTOP_RENDERER_RUNTIME_CLIENT_CAPABILITIES } from './runtime-client/desktop-renderer-runtime-capabilities'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import { DESKTOP_RPC_CALLER } from '../runtime/rpc/callers/rpc-caller-identity'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../shared/orchestration/orchestration-runtime-capabilities'
import {
  DEFAULT_LAZY_RPC_METHOD_GROUPS,
  EAGER_RPC_METHODS
} from '../runtime/rpc/methods/eager-rpc-method-registry'
import { DesktopRuntimeSenderLifecycle } from './runtime-client/desktop-runtime-sender-lifecycle'
import { windowOfSender } from '../window/app-window-registry'
import { runWithWindowWriteAttribution } from '../observability/window-write-attribution'
import { publishMobileProjectSections } from '../runtime/sidebar-inputs/catalog/mobile-project-sections-snapshot'
import { setTeammateViewHost } from './runtime-environments/teammate-view/teammate-view-channel'
import { ensureBundledMobileWebBundleCheckedAsync } from '../runtime/rpc/methods/mobile-delivery/bundled-mobile-web-bundle'
import { warmGitBashAvailabilityWithin } from '../pty/shell-startup/git-bash'
import { MACHINE_NAME_PUBLISH_WAIT_MS } from '../runtime/hosts/platform-probe/runtime-machine-name'

function boundTerminalFitRestore(pending: Promise<boolean>): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), TERMINAL_FIT_RESTORE_DEADLINE_MS)
    timer.unref?.()
  })
  return Promise.race([pending, deadline]).finally(() => clearTimeout(timer))
}

export function registerRuntimeHandlers(runtime: OrcaRuntimeService): void {
  void ensureBundledMobileWebBundleCheckedAsync().catch(() => {})
  const pendingTerminalFitRestores = new Map<string, Promise<boolean>>()
  const desktopSenders = new DesktopRuntimeSenderLifecycle(runtime)
  ipcMain.removeHandler('runtime:syncWindowGraph')
  ipcMain.removeHandler('runtime:getStatus')
  ipcMain.removeHandler('runtime:call')
  ipcMain.removeHandler('runtime:subscribe')
  ipcMain.removeAllListeners('runtime:unsubscribe')
  ipcMain.removeHandler('ephemeralVm:resumeWorkspace')
  ipcMain.removeHandler('ephemeralVm:suspendWorkspace')

  // The window's wake shares the runtime's single VM wake path with its sleep's suspend.
  ipcMain.handle('ephemeralVm:resumeWorkspace', async (_event, args: { workspaceId: string }) => {
    const { toWorkspaceLifecycleResult } =
      await import('../ephemeral-vm/workspace-lifecycle-result')
    return toWorkspaceLifecycleResult(() => runtime.wakeWorkspaceVm(args.workspaceId))
  })
  // Suspend VM with nothing open; a workspace with open panels sleeps, which suspends it after.
  ipcMain.handle('ephemeralVm:suspendWorkspace', async (_event, args: { workspaceId: string }) => {
    const { toWorkspaceLifecycleResult } =
      await import('../ephemeral-vm/workspace-lifecycle-result')
    return toWorkspaceLifecycleResult(async () => {
      await runtime.suspendWorkspaceVm(args.workspaceId)
      return null
    })
  })

  ipcMain.handle(
    'runtime:syncWindowGraph',
    async (event, graph: RuntimeRendererSyncWindowGraph): Promise<RuntimeSyncWindowGraphResult> => {
      const window = BrowserWindow.fromWebContents(event.sender)
      if (!window) {
        throw new Error('Runtime graph sync must originate from a BrowserWindow')
      }
      if (event.senderFrame !== event.sender.mainFrame) {
        // Queued calls from a disposed frame must not settle the replacement document's generation.
        throw new Error('Runtime graph sync must originate from the current main frame')
      }
      if (typeof graph.rendererGeneration !== 'string' || graph.rendererGeneration.length === 0) {
        throw new Error('Runtime graph sync requires a renderer generation')
      }
      const registered = windowOfSender(event.sender)
      if (registered && registered.trust !== 'full') {
        throw new Error('Runtime graph sync requires a full app window')
      }
      const frame = event.senderFrame
      const result = await runtime.syncWindowGraph(window.id, graph)
      if (window.isDestroyed() || frame !== event.sender.mainFrame) {
        throw new Error('Runtime graph sender changed during publication')
      }
      // Only the authoritative window's accepted graph may publish its project catalog.
      if (
        window.id === result.authoritativeWindowId &&
        graph.projectSectionCatalog &&
        publishMobileProjectSections(graph.projectSectionCatalog)
      ) {
        // Why: phones re-read on main's reposChanged before this publish landed (#37067); every client version handles reposChanged.
        runtime.notifyReposChangedForRemoteClients()
      }
      return result
    }
  )

  ipcMain.removeHandler('runtime:syncAgentStatus')
  ipcMain.handle('runtime:syncAgentStatus', (event, batch: RendererStatusPublication) => {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!window || event.senderFrame !== event.sender.mainFrame) {
      return { accepted: false, reason: 'superseded' }
    }
    const registered = windowOfSender(event.sender)
    if (registered && registered.trust !== 'full') {
      return { accepted: false, reason: 'superseded' }
    }
    return runtime.syncRendererAgentStatus(window.id, batch)
  })

  ipcMain.handle('runtime:getStatus', async (): Promise<RuntimeStatus> => {
    // Match status.get's capped name wait; later reads pick up a lookup that is still running.
    await Promise.all([
      runtime.machineNameReady(),
      warmGitBashAvailabilityWithin(MACHINE_NAME_PUBLISH_WAIT_MS),
      ensureBundledMobileWebBundleCheckedAsync()
    ])
    return runtime.getStatus()
  })

  // Registry build walks every method; do it once, not per IPC call.
  const dispatcher = new RpcDispatcher({
    runtime,
    methods: EAGER_RPC_METHODS,
    lazyGroups: DEFAULT_LAZY_RPC_METHOD_GROUPS
  })
  // The window's views of teammates' workspaces are answered by the same dispatcher.
  setTeammateViewHost({ runtime, dispatcher })

  ipcMain.handle(
    'runtime:call',
    async (
      event,
      args: {
        method: string
        params?: unknown
        orchestration?: { contractVersion: number; requestId: string }
      }
    ): Promise<RuntimeRpcResponse<unknown>> => {
      if (event.senderFrame !== event.sender.mainFrame) {
        throw new Error('Runtime RPC call must originate from the current main frame')
      }
      const senderWindow = windowOfSender(event.sender)
      const attribution = senderWindow
        ? {
            windowKey: senderWindow.windowKey,
            windowKind: senderWindow.kind,
            webContentsId: senderWindow.webContentsId
          }
        : undefined
      return runWithWindowWriteAttribution(attribution, () =>
        dispatcher.dispatch(
          {
            id: 'desktop-ipc',
            authToken: 'desktop-ipc',
            // The renderer ships with this main process, so it always speaks the current contract.
            orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
            method: args.method,
            params: args.params,
            ...(args.orchestration
              ? {
                  orchestrationContractVersion: args.orchestration.contractVersion,
                  orchestrationRequestId: args.orchestration.requestId
                }
              : {})
          },
          {
            clientId: 'desktop-renderer',
            caller: DESKTOP_RPC_CALLER,
            clientKind: 'runtime',
            connectionId: desktopSenders.connectionIdFor(event.sender),
            windowKey: senderWindow?.windowKey,
            clientCapabilities: DESKTOP_RENDERER_RUNTIME_CLIENT_CAPABILITIES
          }
        )
      )
    }
  )

  ipcMain.handle(
    'runtime:subscribe',
    (
      event,
      args: { subscriptionId: string; method: string; params?: unknown }
    ): { subscribed: boolean } => {
      if (event.senderFrame !== event.sender.mainFrame) {
        throw new Error('Runtime subscription must originate from the current main frame')
      }
      const senderSubscriptions = desktopSenders.subscriptionsFor(event.sender)
      const connectionId = desktopSenders.connectionIdFor(event.sender)
      const previous = senderSubscriptions.get(args.subscriptionId)
      previous?.abort()
      const controller = new AbortController()
      senderSubscriptions.set(args.subscriptionId, controller)
      const channel = `runtime:subscription:${args.subscriptionId}`
      // Streaming outlives dispatch setup; unsubscribe or sender retirement owns cancellation.
      void dispatcher.dispatchStreamingObjects(
        {
          id: args.subscriptionId,
          authToken: 'desktop-ipc',
          method: args.method,
          params: args.params
        },
        (response) => {
          if (!controller.signal.aborted && !event.sender.isDestroyed()) {
            event.sender.send(channel, response)
          }
        },
        {
          signal: controller.signal,
          clientId: 'desktop-renderer',
          caller: DESKTOP_RPC_CALLER,
          clientKind: 'runtime',
          connectionId,
          windowKey: windowOfSender(event.sender)?.windowKey,
          clientCapabilities: DESKTOP_RENDERER_RUNTIME_CLIENT_CAPABILITIES
        }
      )
      return { subscribed: true }
    }
  )

  ipcMain.on('runtime:unsubscribe', (event, args: { subscriptionId: string }) => {
    const senderSubscriptions = desktopSenders.existingSubscriptionsFor(event.sender)
    senderSubscriptions?.get(args.subscriptionId)?.abort()
    senderSubscriptions?.delete(args.subscriptionId)
  })

  ipcMain.removeHandler('runtime:getTerminalFitOverrides')
  ipcMain.handle(
    'runtime:getTerminalFitOverrides',
    (): {
      ptyId: string
      mode: 'mobile-fit' | 'remote-desktop-fit'
      cols: number
      rows: number
    }[] => {
      const overrides = runtime.getAllTerminalFitOverrides()
      return Array.from(overrides.entries()).map(([ptyId, override]) => ({
        ptyId,
        ...override
      }))
    }
  )

  ipcMain.removeHandler('runtime:getTerminalDrivers')
  ipcMain.handle(
    'runtime:getTerminalDrivers',
    (): { ptyId: string; driver: RuntimeTerminalDriverState }[] => {
      const drivers = runtime.getAllTerminalDrivers()
      return Array.from(drivers.entries()).map(([ptyId, driver]) => ({ ptyId, driver }))
    }
  )

  ipcMain.removeHandler('runtime:getBrowserDrivers')
  ipcMain.handle(
    'runtime:getBrowserDrivers',
    (): { browserPageId: string; driver: RuntimeTerminalDriverState }[] => {
      const drivers = runtime.getAllBrowserDrivers()
      return Array.from(drivers.entries()).map(([browserPageId, driver]) => ({
        browserPageId,
        driver
      }))
    }
  )

  ipcMain.removeHandler('runtime:getBrowserRemoteViewerPages')
  ipcMain.handle('runtime:getBrowserRemoteViewerPages', (): string[] =>
    runtime.getBrowserRemoteViewerPages()
  )

  // In-memory renderer rows need a main-owned source for reload restoration.
  ipcMain.removeHandler('runtime:getClientHostedBrowserRows')
  ipcMain.handle('runtime:getClientHostedBrowserRows', (): ClientHostedBrowserRowsEvent[] =>
    runtime.listClientHostedBrowserRows()
  )

  // Restore desktop dimensions through the mobile display-mode path so subscribers receive resize events.
  ipcMain.removeHandler('runtime:restoreTerminalFit')
  ipcMain.handle('runtime:restoreTerminalFit', async (_event, args: { ptyId: string }) => {
    // Take back input and sizing for desktop (docs/mobile-presence-lock.md).
    // Keep one reclaim per PTY through caller timeouts; retries cannot bypass layout serialization.
    let pending = pendingTerminalFitRestores.get(args.ptyId)
    if (!pending) {
      try {
        let tracked!: Promise<boolean>
        const clearTrackedRestore = (): void => {
          if (pendingTerminalFitRestores.get(args.ptyId) === tracked) {
            pendingTerminalFitRestores.delete(args.ptyId)
          }
        }
        tracked = runtime.reclaimTerminalForDesktop(args.ptyId).then(
          (restored) => {
            clearTrackedRestore()
            return restored
          },
          () => {
            clearTrackedRestore()
            return false
          }
        )
        pending = tracked
        pendingTerminalFitRestores.set(args.ptyId, pending)
      } catch {
        return { restored: false }
      }
    }
    return { restored: await boundTerminalFitRestore(pending) }
  })

  ipcMain.removeHandler('runtime:reclaimBrowserForDesktop')
  ipcMain.handle(
    'runtime:reclaimBrowserForDesktop',
    (_event, args: { browserPageId: string }): { reclaimed: boolean } => {
      try {
        return { reclaimed: runtime.reclaimBrowserForDesktop(args.browserPageId) }
      } catch {
        return { reclaimed: false }
      }
    }
  )
}
