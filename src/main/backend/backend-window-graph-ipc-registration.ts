import type { RendererStatusPublication } from '#shared/agent-status/renderer-status-publication'
import {
  BACKEND_WINDOW_GRAPH_IPC_INVOKE_CHANNELS,
  BACKEND_WINDOW_GRAPH_LIFECYCLE_NOTIFY_CHANNEL,
  BackendWindowGraphLifecycleEventSchema,
  type BackendWindowGraphLifecycleEvent
} from '#shared/backend/backend-window-graph-ipc-channels'
import { BackendWindowVisibilityStateSchema } from '#shared/backend/backend-window-host-contract'
import { WindowAgentSenderDeltaEncoder } from '#shared/orchestration/mailbox/agent-sender-publication-delta'
import { WindowAgentOrchestrationDeltaEncoder } from '#shared/orchestration/agent-orchestration-publication-delta'
import type {
  RuntimeRendererSyncWindowGraph,
  RuntimeStatus,
  RuntimeSyncWindowGraphResult
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { MAIN_WINDOW_KEY } from '#shared/window-ownership/window-claims'
import type { AgentHookIpcRegistrar } from '../ipc/agent-hooks/agent-hooks'
import { warmGitBashAvailabilityWithin } from '../pty/shell-startup/git-bash'
import { MACHINE_NAME_PUBLISH_WAIT_MS } from '../runtime/hosts/platform-probe/runtime-machine-name'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  ensureBundledMobileWebBundleCheckedAsync,
  warmBundledMobileWebBundle
} from '../runtime/rpc/methods/mobile-delivery/bundled-mobile-web-bundle'
import type { RuntimeRendererReloadFence } from '../runtime/session-graph/renderer-reload-fence'
import { assertUniqueRuntimeGraphTabIds } from '../runtime/session-graph/runtime-graph-tab-ids'
import { assertBrowserPageInventoryFrames } from '../runtime/session-tabs/inventory/mobile-session-inventory-base'
import { publishMobileProjectSections } from '../runtime/sidebar-inputs/catalog/mobile-project-sections-snapshot'
import type { BackendExposedCoreServices } from './core-runtime'
import { resolveBackendSenderWindow } from './backend-core-ipc-host'

/** Registers backend-owned `runtime:*` window-graph/status/browser-driver IPC and window lifecycle. */
export function registerBackendWindowGraphIpcHandlers({
  registrar,
  runtime,
  services,
  onWindowLifecycle
}: {
  readonly registrar: AgentHookIpcRegistrar
  readonly runtime: OrcaRuntimeService
  readonly services?: Pick<BackendExposedCoreServices, 'automations'>
  readonly onWindowLifecycle?: (ev: BackendWindowGraphLifecycleEvent) => void
}): () => void {
  warmBundledMobileWebBundle()
  const senderDeltaEncoder = new WindowAgentSenderDeltaEncoder()
  const orchestrationDeltaEncoder = new WindowAgentOrchestrationDeltaEncoder()
  const windows = new Map<number, 'attached' | 'closed'>()
  const activeReloadFences = new Map<
    number,
    { reloadToken: number; fence: RuntimeRendererReloadFence | null }
  >()
  let disposed = false
  const graphPart = runtime.parts.graph

  const attachOnce = (windowId: number): void => {
    if (!windows.has(windowId)) {
      windows.set(windowId, 'attached')
      graphPart.attachWindow(windowId)
    }
  }

  const onVisibility = (_event: unknown, payload: unknown): void => {
    const parsed = disposed ? null : BackendWindowVisibilityStateSchema.safeParse(payload)
    if (!parsed?.success) {
      return
    }
    const mainRow = parsed.data.windows.find((row) => row.windowKey === MAIN_WINDOW_KEY)
    if (mainRow && !mainRow.crashed && mainRow.windowId > 0) {
      attachOnce(mainRow.windowId)
    }
    for (const row of parsed.data.windows) {
      if (row.windowKey !== MAIN_WINDOW_KEY && !row.crashed && row.windowId > 0) {
        attachOnce(row.windowId)
      }
    }
  }

  const onGraphLifecycle = (_event: unknown, payload: unknown): void => {
    const parsed = disposed ? null : BackendWindowGraphLifecycleEventSchema.safeParse(payload)
    if (!parsed?.success) {
      return
    }
    const ev = parsed.data
    if (ev.op === 'windowAttached' || ev.op === 'reloadStarted') {
      attachOnce(ev.windowId)
      if (ev.op === 'windowAttached') {
        return
      }
      onWindowLifecycle?.(ev)
      if (ev.isMain) {
        runtime.parts.events.agentList.withhold()
      }
      const fence = runtime.parts.window.graphAuthority.isHeadless
        ? null
        : graphPart.graphLifecycle.markRendererReloading(ev.windowId)
      activeReloadFences.set(ev.windowId, { reloadToken: ev.reloadToken, fence })
      return
    }
    if (ev.op === 'reloadCancelled') {
      const active = activeReloadFences.get(ev.windowId)
      if (!active || active.reloadToken !== ev.reloadToken) {
        return
      }
      activeReloadFences.delete(ev.windowId)
      onWindowLifecycle?.(ev)
      if (active.fence) {
        graphPart.graphLifecycle.markRendererReloadCancelled(ev.windowId, active.fence)
      }
      if (ev.isMain) {
        runtime.parts.events.agentList.restore()
      }
      return
    }
    if (ev.op === 'loadFinished') {
      onWindowLifecycle?.(ev)
      return
    }
    if (ev.op === 'rendererFailed') {
      activeReloadFences.delete(ev.windowId)
      onWindowLifecycle?.(ev)
      graphPart.graphLifecycle.markGraphReloadFailed(ev.windowId, ev.reason)
      if (ev.isMain) {
        runtime.parts.events.agentList.set(null)
      }
      return
    }
    activeReloadFences.delete(ev.windowId)
    windows.set(ev.windowId, 'closed')
    onWindowLifecycle?.(ev)
    senderDeltaEncoder.deleteWindow(ev.windowId)
    orchestrationDeltaEncoder.deleteWindow(ev.windowId)
    if (ev.isMain) {
      runtime.parts.events.agentList.set(null)
    }
    graphPart.graphLifecycle.markGraphUnavailable(ev.windowId)
  }

  registrar.on('window:visibility', onVisibility)
  registrar.on(BACKEND_WINDOW_GRAPH_LIFECYCLE_NOTIFY_CHANNEL, onGraphLifecycle)

  registrar.handle(
    'runtime:syncWindowGraph',
    async (event, graph: RuntimeRendererSyncWindowGraph): Promise<RuntimeSyncWindowGraphResult> => {
      const senderWindow = resolveBackendSenderWindow(event.sender)
      const windowId = senderWindow?.windowId
      if (!senderWindow || typeof windowId !== 'number' || windowId <= 0) {
        throw new Error('Runtime graph sync requires a full app window')
      }
      if (typeof graph.rendererGeneration !== 'string' || graph.rendererGeneration.length === 0) {
        throw new Error('Runtime graph sync requires a renderer generation')
      }
      if (windows.get(windowId) === 'closed' || event.sender.isDestroyed()) {
        throw new Error('Runtime graph sender changed during publication')
      }
      assertUniqueRuntimeGraphTabIds(graph.tabs)
      assertBrowserPageInventoryFrames(graph.mobileSessionTabs)
      runtime.parts.window.graphAuthority.releaseEndedHeadlessPromotion()
      windows.set(windowId, 'attached')
      graphPart.attachWindow(windowId)
      const activeReload = activeReloadFences.get(windowId)
      const result = await graphPart.syncWindowGraph(windowId, graph)
      if (windows.get(windowId) === 'closed' || event.sender.isDestroyed()) {
        throw new Error('Runtime graph sender changed during publication')
      }
      services?.automations.onWindowGraphReady()
      if (activeReload) {
        // A matching cancellation still has to restore the agent list.
        activeReload.fence = null
      }
      if (
        windowId === result.authoritativeWindowId &&
        graph.projectSectionCatalog &&
        publishMobileProjectSections(graph.projectSectionCatalog, windowId)
      ) {
        runtime.parts.events.notifyReposChangedForRemoteClients()
      }
      const senderEncoded = senderDeltaEncoder.encodeReply(
        windowId,
        graph.rendererGeneration,
        graph.agentSenderBase,
        result,
        () => {}
      )
      return orchestrationDeltaEncoder.encodeReply(
        windowId,
        graph.rendererGeneration,
        graph.agentOrchestrationBase,
        senderEncoded
      )
    }
  )

  registrar.handle('runtime:syncAgentStatus', (event, batch: RendererStatusPublication) => {
    const senderWindow = resolveBackendSenderWindow(event.sender)
    const windowId = senderWindow?.windowId
    if (!senderWindow || typeof windowId !== 'number' || windowId <= 0) {
      return { accepted: false, reason: 'superseded' }
    }
    return runtime.parts.tabs.rendererStatusBatches.apply(windowId, batch)
  })

  registrar.handle('runtime:getStatus', async (): Promise<RuntimeStatus> => {
    warmBundledMobileWebBundle()
    await Promise.all([
      runtime.parts.host.machineNameReady(),
      warmGitBashAvailabilityWithin(MACHINE_NAME_PUBLISH_WAIT_MS)
    ])
    await ensureBundledMobileWebBundleCheckedAsync()
    return runtime.parts.host.getStatus()
  })

  registrar.handle('runtime:getBrowserDrivers', () =>
    Array.from(runtime.getAllBrowserDrivers().entries()).map(([browserPageId, driver]) => ({
      browserPageId,
      driver
    }))
  )

  registrar.handle('runtime:getBrowserRemoteViewerPages', () =>
    runtime.parts.browser.getBrowserRemoteViewerPages()
  )

  registrar.handle('runtime:getClientHostedBrowserRows', () =>
    runtime.parts.browser.listClientHostedBrowserRows()
  )

  registrar.handle(
    'runtime:reclaimBrowserForDesktop',
    (_event, args: { browserPageId: string }): { reclaimed: boolean } => {
      try {
        return { reclaimed: runtime.reclaimBrowserForDesktop(args.browserPageId) }
      } catch {
        return { reclaimed: false }
      }
    }
  )

  return () => {
    if (disposed) {
      return
    }
    disposed = true
    windows.clear()
    activeReloadFences.clear()
    registrar.removeListener?.('window:visibility', onVisibility)
    registrar.removeListener?.(BACKEND_WINDOW_GRAPH_LIFECYCLE_NOTIFY_CHANNEL, onGraphLifecycle)
    for (const channel of BACKEND_WINDOW_GRAPH_IPC_INVOKE_CHANNELS) {
      registrar.removeHandler?.(channel)
    }
  }
}
