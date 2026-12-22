import type { RendererStatusPublication } from '../../shared/agent-status/renderer-status-publication'
import {
  BACKEND_WINDOW_GRAPH_IPC_INVOKE_CHANNELS,
  BACKEND_WINDOW_GRAPH_LIFECYCLE_NOTIFY_CHANNEL,
  BackendWindowGraphLifecycleEventSchema
} from '../../shared/backend/backend-window-graph-ipc-channels'
import { BackendWindowVisibilityStateSchema } from '../../shared/backend/backend-window-host-contract'
import { WindowAgentSenderDeltaEncoder } from '../../shared/orchestration/mailbox/agent-sender-publication-delta'
import type {
  RuntimeRendererSyncWindowGraph,
  RuntimeStatus,
  RuntimeSyncWindowGraphResult
} from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { MAIN_WINDOW_KEY } from '../../shared/window-ownership/window-claims'
import type { AgentHookIpcRegistrar } from '../ipc/agent-hooks/agent-hooks'
import { warmGitBashAvailabilityWithin } from '../pty/shell-startup/git-bash'
import { MACHINE_NAME_PUBLISH_WAIT_MS } from '../runtime/hosts/platform-probe/runtime-machine-name'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { ensureBundledMobileWebBundleCheckedAsync } from '../runtime/rpc/methods/mobile-delivery/bundled-mobile-web-bundle'
import type { RuntimeRendererReloadFence } from '../runtime/session-graph/renderer-reload-fence'
import { publishMobileProjectSections } from '../runtime/sidebar-inputs/catalog/mobile-project-sections-snapshot'
import { resolveBackendSenderWindow } from './backend-core-ipc-host'

export type RegisterBackendWindowGraphIpcOptions = {
  readonly registrar: AgentHookIpcRegistrar
  readonly runtime: OrcaRuntimeService
}

/** Registers backend-owned `runtime:*` window-graph/status/browser-driver IPC and window lifecycle. */
export function registerBackendWindowGraphIpcHandlers(
  options: RegisterBackendWindowGraphIpcOptions
): () => void {
  const { registrar, runtime } = options
  void ensureBundledMobileWebBundleCheckedAsync().catch(() => {})
  const senderDeltaEncoder = new WindowAgentSenderDeltaEncoder()
  const closedWindowIds = new Set<number>()
  let liveMainWindowId: number | null = null
  const activeReloadFences = new Map<
    number,
    { reloadToken: number; fence: RuntimeRendererReloadFence | null }
  >()
  let disposed = false

  const attachDesktopWindow = (windowId: number, isMain: boolean): void => {
    if (disposed || windowId <= 0 || closedWindowIds.has(windowId)) {
      return
    }
    if (isMain) {
      liveMainWindowId = windowId
    } else if (liveMainWindowId !== null && !closedWindowIds.has(liveMainWindowId)) {
      runtime.attachWindow(liveMainWindowId)
    }
    runtime.attachWindow(windowId)
  }

  const onVisibility = (_event: unknown, payload: unknown): void => {
    const parsed = disposed ? null : BackendWindowVisibilityStateSchema.safeParse(payload)
    if (!parsed?.success) {
      return
    }
    const mainRow = parsed.data.windows.find((row) => row.windowKey === MAIN_WINDOW_KEY)
    if (mainRow && !mainRow.crashed && mainRow.windowId > 0) {
      attachDesktopWindow(mainRow.windowId, true)
    }
    for (const row of parsed.data.windows) {
      if (row.windowKey !== MAIN_WINDOW_KEY && !row.crashed && row.windowId > 0) {
        attachDesktopWindow(row.windowId, false)
      }
    }
  }

  const onGraphLifecycle = (_event: unknown, payload: unknown): void => {
    const parsed = disposed ? null : BackendWindowGraphLifecycleEventSchema.safeParse(payload)
    if (!parsed?.success) {
      return
    }
    const ev = parsed.data
    if (ev.op === 'windowAttached') {
      attachDesktopWindow(ev.windowId, ev.isMain)
      return
    }
    if (ev.op === 'reloadStarted') {
      attachDesktopWindow(ev.windowId, ev.isMain)
      if (ev.isMain) {
        runtime.withholdAgentList()
      }
      const fence = runtime.markRendererReloading(ev.windowId)
      activeReloadFences.set(ev.windowId, { reloadToken: ev.reloadToken, fence })
      return
    }
    if (ev.op === 'reloadCancelled') {
      const active = activeReloadFences.get(ev.windowId)
      if (!active || active.reloadToken !== ev.reloadToken) {
        return
      }
      activeReloadFences.delete(ev.windowId)
      if (active.fence) {
        runtime.markRendererReloadCancelled(ev.windowId, active.fence)
      }
      if (ev.isMain) {
        runtime.restoreAgentList()
      }
      return
    }
    if (ev.op === 'rendererFailed') {
      activeReloadFences.delete(ev.windowId)
      runtime.markGraphReloadFailed(ev.windowId, ev.reason)
      if (ev.isMain) {
        runtime.setAgentListPublication(null)
      }
      return
    }
    activeReloadFences.delete(ev.windowId)
    if (ev.isMain || ev.windowId === liveMainWindowId) {
      liveMainWindowId = null
    }
    closedWindowIds.add(ev.windowId)
    senderDeltaEncoder.deleteWindow(ev.windowId)
    if (ev.isMain) {
      runtime.setAgentListPublication(null)
    }
    runtime.markGraphUnavailable(ev.windowId)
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
      if (closedWindowIds.has(windowId) || event.sender.isDestroyed()) {
        throw new Error('Runtime graph sender changed during publication')
      }
      attachDesktopWindow(windowId, senderWindow.windowKey === MAIN_WINDOW_KEY)
      const result = await runtime.syncWindowGraph(windowId, graph)
      if (closedWindowIds.has(windowId) || event.sender.isDestroyed()) {
        throw new Error('Runtime graph sender changed during publication')
      }
      activeReloadFences.delete(windowId)
      if (
        windowId === result.authoritativeWindowId &&
        graph.projectSectionCatalog &&
        publishMobileProjectSections(graph.projectSectionCatalog, windowId)
      ) {
        runtime.notifyReposChangedForRemoteClients()
      }
      return senderDeltaEncoder.encodeReply(
        windowId,
        graph.rendererGeneration,
        graph.agentSenderBase,
        result,
        () => {}
      )
    }
  )

  registrar.handle('runtime:syncAgentStatus', (event, batch: RendererStatusPublication) => {
    const senderWindow = resolveBackendSenderWindow(event.sender)
    const windowId = senderWindow?.windowId
    if (!senderWindow || typeof windowId !== 'number' || windowId <= 0) {
      return { accepted: false, reason: 'superseded' }
    }
    return runtime.syncRendererAgentStatus(windowId, batch)
  })

  registrar.handle('runtime:getStatus', async (): Promise<RuntimeStatus> => {
    await Promise.all([
      runtime.machineNameReady(),
      warmGitBashAvailabilityWithin(MACHINE_NAME_PUBLISH_WAIT_MS),
      ensureBundledMobileWebBundleCheckedAsync()
    ])
    return runtime.getStatus()
  })

  registrar.handle('runtime:getBrowserDrivers', () =>
    Array.from(runtime.getAllBrowserDrivers().entries()).map(([browserPageId, driver]) => ({
      browserPageId,
      driver
    }))
  )

  registrar.handle('runtime:getBrowserRemoteViewerPages', () =>
    runtime.getBrowserRemoteViewerPages()
  )

  registrar.handle('runtime:getClientHostedBrowserRows', () =>
    runtime.listClientHostedBrowserRows()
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
    liveMainWindowId = null
    closedWindowIds.clear()
    activeReloadFences.clear()
    registrar.removeListener?.('window:visibility', onVisibility)
    registrar.removeListener?.(BACKEND_WINDOW_GRAPH_LIFECYCLE_NOTIFY_CHANNEL, onGraphLifecycle)
    for (const channel of BACKEND_WINDOW_GRAPH_IPC_INVOKE_CHANNELS) {
      registrar.removeHandler?.(channel)
    }
  }
}
