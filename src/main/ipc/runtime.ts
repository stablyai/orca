import type { RendererStatusPublication } from '../../shared/agent-status/renderer-status-publication'
import { BrowserWindow, ipcMain } from 'electron'
import {
  claimQuietWake,
  endQuietWake,
  markQuietWake,
  noteQuietWakeWoke,
  takeQuietWakeResumed
} from '../ephemeral-vm/quiet-wakes'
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
import { ALL_RPC_METHODS } from '../runtime/rpc/methods/rpc-method-registry'
import { DesktopRuntimeSenderLifecycle } from './runtime-client/desktop-runtime-sender-lifecycle'
import { toWorkspaceLifecycleResult } from '../ephemeral-vm/workspace-lifecycle-result'
import { publishMobileProjectSections } from '../runtime/sidebar-inputs/catalog/mobile-project-sections-snapshot'

function boundTerminalFitRestore(pending: Promise<boolean>): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), TERMINAL_FIT_RESTORE_DEADLINE_MS)
    timer.unref?.()
  })
  return Promise.race([pending, deadline]).finally(() => clearTimeout(timer))
}

export function registerRuntimeHandlers(runtime: OrcaRuntimeService): void {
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
  ipcMain.handle(
    'ephemeralVm:resumeWorkspace',
    (_event, args: { workspaceId: string; quiet?: boolean; claimOnly?: boolean }) => {
      // An intent wake fails without a trace; an open (no `quiet`) claims any such wake in flight.
      if (args.claimOnly === true) {
        // The window opened (or is showing) this workspace: never sleep it as unopened. No wake.
        claimQuietWake(args.workspaceId)
        return Promise.resolve({ ok: true as const, runtime: null })
      }
      if (args.quiet === true) {
        markQuietWake(args.workspaceId)
      } else {
        claimQuietWake(args.workspaceId)
      }
      return toWorkspaceLifecycleResult(() => runtime.wakeWorkspaceVm(args.workspaceId)).then(
        (result) => {
          if (args.quiet === true) {
            // A VM already up (or recorded so) resumes nothing: no wake to count, no short idle window.
            const resumed = takeQuietWakeResumed(args.workspaceId)
            if (result.ok && resumed) {
              noteQuietWakeWoke(args.workspaceId)
            }
            endQuietWake(args.workspaceId)
            return result.ok ? { ...result, resumed } : result
          }
          return result
        }
      )
    }
  )
  // Suspend VM with nothing open; a workspace with open panels sleeps, which suspends it after.
  ipcMain.handle('ephemeralVm:suspendWorkspace', (_event, args: { workspaceId: string }) =>
    toWorkspaceLifecycleResult(async () => {
      await runtime.suspendWorkspaceVm(args.workspaceId)
      return null
    })
  )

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
      const frame = event.senderFrame
      const result = await runtime.syncWindowGraph(window.id, graph)
      if (window.isDestroyed() || frame !== event.sender.mainFrame) {
        throw new Error('Runtime graph sender changed during publication')
      }
      // Only the authoritative window's accepted graph may publish its project catalog.
      if (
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
    return runtime.syncRendererAgentStatus(window.id, batch)
  })

  ipcMain.handle('runtime:getStatus', async (): Promise<RuntimeStatus> => {
    // Match status.get's capped name wait; later reads pick up a lookup that is still running.
    await runtime.machineNameReady()
    return runtime.getStatus()
  })

  // Registry build walks every method; do it once, not per IPC call.
  const dispatcher = new RpcDispatcher({ runtime, methods: ALL_RPC_METHODS })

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
      return dispatcher.dispatch(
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
          clientCapabilities: DESKTOP_RENDERER_RUNTIME_CLIENT_CAPABILITIES
        }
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
