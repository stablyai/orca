import type { RendererStatusPublication } from '../../shared/agent-status/renderer-status-publication'
import { BrowserWindow, ipcMain } from 'electron'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type {
  RuntimeRendererSyncWindowGraph,
  RuntimeStatus,
  RuntimeSyncWindowGraphResult
} from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeRpcResponse } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { createRuntimeTerminalFitHandlers } from './runtime-terminal-fit-handlers'
import {
  DESKTOP_RENDERER_RUNTIME_CLIENT_CAPABILITIES,
  desktopRuntimeCaller
} from './runtime-client/desktop-renderer-runtime-capabilities'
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
import { WindowAgentSenderDeltaEncoder } from '../../shared/orchestration/mailbox/agent-sender-publication-delta'
import {
  authorizeNativeChatResponse,
  createReasoningDeliveryDecoder,
  reasoningDocumentToken,
  reasoningTranslationAuthorizationGeneration
} from '../native-chat/translation/reasoning-translation-authorization'

export function registerRuntimeHandlers(runtime: OrcaRuntimeService): void {
  void ensureBundledMobileWebBundleCheckedAsync().catch(() => {})
  const terminalFitHandlers = createRuntimeTerminalFitHandlers(runtime)
  const senderDeltaEncoder = new WindowAgentSenderDeltaEncoder()
  const trackedSenderWindowIds = new Set<number>()
  const desktopSenders = new DesktopRuntimeSenderLifecycle(runtime)
  const replaceHandler = (channel: string, handler: Parameters<typeof ipcMain.handle>[1]): void => {
    ipcMain.removeHandler(channel)
    ipcMain.handle(channel, handler)
  }
  ipcMain.removeHandler('runtime:syncWindowGraph')
  ipcMain.removeHandler('runtime:getStatus')
  ipcMain.removeHandler('runtime:call')
  ipcMain.removeHandler('runtime:subscribe')
  ipcMain.removeAllListeners('runtime:unsubscribe')

  // The window's wake shares the runtime's single VM wake path with its sleep's suspend.
  replaceHandler('ephemeralVm:resumeWorkspace', async (_event, args: { workspaceId: string }) => {
    const { toWorkspaceLifecycleResult } =
      await import('../ephemeral-vm/workspace-lifecycle-result')
    return toWorkspaceLifecycleResult(() => runtime.wakeWorkspaceVm(args.workspaceId))
  })
  // Suspend VM with nothing open; a workspace with open panels sleeps, which suspends it after.
  replaceHandler('ephemeralVm:suspendWorkspace', async (_event, args: { workspaceId: string }) => {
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
        publishMobileProjectSections(graph.projectSectionCatalog, window.id)
      ) {
        // Why: phones re-read on main's reposChanged before this publish landed (#37067); every client version handles reposChanged.
        runtime.notifyReposChangedForRemoteClients()
      }
      return senderDeltaEncoder.encodeReply(
        window.id,
        graph.rendererGeneration,
        graph.agentSenderBase,
        result,
        () => {
          const windowId = window.id
          if (!trackedSenderWindowIds.has(windowId)) {
            trackedSenderWindowIds.add(windowId)
            window.once('closed', () => {
              trackedSenderWindowIds.delete(windowId)
              senderDeltaEncoder.deleteWindow(windowId)
            })
          }
        }
      )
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
      const documentToken = reasoningDocumentToken(event.senderFrame)
      const generation = reasoningTranslationAuthorizationGeneration(event.sender.id)
      const senderWindow = windowOfSender(event.sender)
      const attribution = senderWindow
        ? {
            windowKey: senderWindow.windowKey,
            windowKind: senderWindow.kind,
            webContentsId: senderWindow.webContentsId
          }
        : undefined
      const response = await runWithWindowWriteAttribution(attribution, () =>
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
            ...desktopRuntimeCaller(args.method),
            clientKind: 'runtime',
            connectionId: desktopSenders.connectionIdFor(event.sender),
            windowKey: senderWindow?.windowKey,
            clientCapabilities: DESKTOP_RENDERER_RUNTIME_CLIENT_CAPABILITIES
          }
        )
      )
      authorizeNativeChatResponse(event.sender, documentToken, args.method, response, generation)
      return response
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
      const documentToken = reasoningDocumentToken(event.senderFrame)
      const generation = reasoningTranslationAuthorizationGeneration(event.sender.id)
      const senderSubscriptions = desktopSenders.subscriptionsFor(event.sender)
      const connectionId = desktopSenders.connectionIdFor(event.sender)
      const previous = senderSubscriptions.get(args.subscriptionId)
      previous?.abort()
      const controller = new AbortController()
      senderSubscriptions.set(args.subscriptionId, controller)
      const channel = `runtime:subscription:${args.subscriptionId}`
      const decodeDelivery = createReasoningDeliveryDecoder(args.method)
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
            const decoded = decodeDelivery ? decodeDelivery(response) : response
            if (decoded) {
              authorizeNativeChatResponse(
                event.sender,
                documentToken,
                args.method,
                decoded,
                generation
              )
            }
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

  replaceHandler('runtime:getTerminalFitOverrides', () =>
    terminalFitHandlers.getTerminalFitOverrides()
  )

  replaceHandler('runtime:getTerminalDrivers', () => terminalFitHandlers.getTerminalDrivers())

  replaceHandler('runtime:getBrowserDrivers', () =>
    Array.from(runtime.getAllBrowserDrivers().entries()).map(([browserPageId, driver]) => ({
      browserPageId,
      driver
    }))
  )

  replaceHandler('runtime:getBrowserRemoteViewerPages', () => runtime.getBrowserRemoteViewerPages())

  // In-memory renderer rows need a main-owned source for reload restoration.
  replaceHandler('runtime:getClientHostedBrowserRows', () => runtime.listClientHostedBrowserRows())

  // Restore desktop dimensions through the mobile display-mode path so subscribers receive resize events.
  replaceHandler('runtime:restoreTerminalFit', (_event, args: { ptyId: string }) =>
    terminalFitHandlers.restoreTerminalFit(args)
  )

  replaceHandler(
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
