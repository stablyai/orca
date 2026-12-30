import { app, protocol } from 'electron'
import type { DesktopCore } from '../../core-desktop/desktop-core'
import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { PluginService } from '../../plugins/plugin-service'
import type { CatalogImageLoader } from '../../plugins/catalog/plugin-catalog-image-on-demand'
import type { PluginImageCache } from '../../plugins/media/plugin-image-cache'
import { PLUGIN_IMAGE_SCHEME } from '../../../shared/plugins/images/plugin-image-url'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { setAgentToolHookTerminalResolver } from '../../agent-hooks/tool-events/agent-tool-call-reader'
import { bindChatAppPlugins } from '../../plugins/chat-apps/chat-app-plugin-slot'
import { projectPluginAgentStatusChangedPayload } from '../../plugins/events/plugin-agent-status-event'
import { setPluginHookRunner } from '../../plugins/hooks/plugin-hook-dispatch'
import { setPluginFrameGuestLogSink } from '../../plugins/panels/guest-isolation/plugin-frame-guest-diagnostics'
import {
  bindPluginRuntime,
  createPluginAgentStatusForwarder,
  watchPluginWorkspaceContext
} from '../../plugins/runtime/plugin-runtime-binding'
import { setPluginHostRendererRequest } from '../../plugins/view/plugin-host-renderer-actions'
import { bindPluginDesktopViews } from '../../plugins/view/plugin-view-desktop-binding'
import { createDesktopPluginPairedRuntimeHosts } from '../../plugins/runtime/plugin-paired-runtime-desktop-hosts'
import { createDesktopPluginWslHosts } from '../../plugins/runtime/plugin-desktop-wsl-hosts'
import { setPluginPairedRuntimeHosts } from '../../plugins/workers/host-api/plugin-paired-runtime-hosts'
import { setPluginWslHosts } from '../../plugins/workers/host-api/plugin-wsl-hosts'
import { mainWindow } from '../../window/app-window-registry'
import { mainProcessState as state } from '../main-process-state'
import { emitPluginWorktreeLifecycle } from '../pty-startup/main-process-pty-startup'
import { bindDesktopPluginNotices } from './desktop-plugin-notices'
import { bindPluginRpcServices } from './main-process-plugin-rpc'
import {
  setPluginInstallServicesForRpc,
  setPluginServiceForRpc,
  setPluginViewForRpc
} from '../../runtime/rpc/methods/plugins/plugin-rpc-slots'
import type { PluginMarketplaceServicesPair } from './lazy-plugin-marketplace-services'

export function registerPluginImageProtocol(
  core: DesktopCore,
  pluginImageCache: PluginImageCache
): () => void {
  let pluginImageHandler: ((request: Request) => Promise<Response>) | null = null
  let catalogImages: CatalogImageLoader | null = null
  protocol.handle(PLUGIN_IMAGE_SCHEME, async (request) => {
    if (!pluginImageHandler) {
      const { createPluginImageRequestHandler } =
        await import('../../plugins/media/plugin-image-protocol')
      pluginImageHandler = createPluginImageRequestHandler({
        cache: pluginImageCache,
        loadCatalogImage: async (sha256) => {
          // Why only a loaded service: catalog images are shown by the marketplace, which loads it.
          const marketplace = core.pluginMarketplaceService
          if (!marketplace) {
            return null
          }
          const { CatalogImageLoader } =
            await import('../../plugins/catalog/plugin-catalog-image-on-demand')
          // Why after the import: concurrent first misses must share one loader and its queues.
          catalogImages ??= new CatalogImageLoader(pluginImageCache)
          return catalogImages.loadListed(await marketplace.listCachedSnapshots(), sha256)
        },
        findValidPlugin: (pluginKey) => core.pluginService?.findValidPlugin(pluginKey) ?? null,
        findApprovedPlugin: (pluginKey) =>
          core.pluginService?.findApprovedPlugin(pluginKey, true) ?? null
      })
    }
    return pluginImageHandler(request)
  })
  return () => {
    protocol.unhandle(PLUGIN_IMAGE_SCHEME)
  }
}

export function bindMainProcessPluginRuntimeAndEvents(input: {
  pluginService: PluginService
  runtime: OrcaRuntimeService
  store: Store
  ensureMarketplaceServices: () => Promise<PluginMarketplaceServicesPair>
  registerRollback: (undo: () => void) => void
}): void {
  const { pluginService, runtime, store, ensureMarketplaceServices, registerRollback } = input
  // Bound here, not in the IPC handlers: a headless serve never opens a window to register them.
  registerRollback(() => {
    setPluginHookRunner(null)
    setAgentToolHookTerminalResolver(null)
  })
  const pluginDelegate = bindPluginRuntime(
    pluginService,
    runtime,
    agentHookServer,
    undefined,
    undefined,
    registerRollback
  )
  registerRollback(() => {
    setPluginServiceForRpc(null)
    setPluginInstallServicesForRpc(null)
  })
  bindPluginRpcServices(store, pluginService, ensureMarketplaceServices)
  registerRollback(() => {
    setPluginFrameGuestLogSink(null)
    setPluginHostRendererRequest(null)
    setPluginViewForRpc(null)
    setPluginPairedRuntimeHosts(null)
    setPluginWslHosts(null)
  })
  bindPluginDesktopViews(state.isServeMode, pluginService, mainWindow, runtime)
  setPluginPairedRuntimeHosts(
    state.isServeMode ? null : createDesktopPluginPairedRuntimeHosts(app.getPath('userData'))
  )
  setPluginWslHosts(state.isServeMode ? null : createDesktopPluginWslHosts(app.getPath('userData')))
  // Filter hook/worktree events server-side by each plugin subscription.
  const forwardAgentStatus = createPluginAgentStatusForwarder(pluginDelegate, pluginService)
  registerRollback(
    agentHookServer.subscribeEnrichedStatus((enriched) => {
      forwardAgentStatus(
        () => projectPluginAgentStatusChangedPayload(enriched, store),
        enriched.terminalHandle
      )
    })
  )
  registerRollback(
    watchPluginWorkspaceContext({
      delegate: pluginDelegate,
      events: pluginService,
      onSessionWritten: (listener) => store.onWorkspaceSessionWritten(listener),
      onStateWritten: (listener) => store.onStateWritten(listener)
    })
  )
  registerRollback(runtime.parts.events.onWorktreeLifecycle(emitPluginWorktreeLifecycle))
  bindDesktopPluginNotices(pluginService, store)
  bindChatAppPlugins(pluginService)
  registerRollback(() => bindChatAppPlugins(null))
}
