import { ipcMain } from 'electron'
import { z } from 'zod'
import { addFanoutListeners } from '../../runtime/events/event-listener-fanout'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { Store } from '../../persistence/loading-store/store'
import type { PluginHostCallOutcome } from '../../../shared/plugins/frames/plugin-protocol'
import { getPluginsDataDir } from '../../plugins/discovery/plugin-discovery'
import { takeRequiredPluginFailures } from '../../plugins/catalog/required-plugin-failures'
import type { PluginService } from '../../plugins/plugin-service'
import { rendererPanelOwner } from './plugin-panel-owner-key'
import { registerPluginPanelPushHandlers } from './plugin-panel-push-ipc'
import { registerPluginStatusBarHandlers } from './plugin-status-bar-ipc'
import { isQualifiedPluginKey } from '../../../shared/plugins/frames/plugin-tab-key'
import { pluginConsentRequestSchema } from '../../../shared/plugins/approval/plugin-consent-request'
import {
  registerLazyPluginMarketplaceHandlers,
  type PluginMarketplaceHandlerServicesSource
} from './lazy-plugin-marketplaces-ipc'
import { registerLazyIpcHandleGroup, type IpcHandleRegistrar } from '../lazy-ipc-handle-group'

const PLUGIN_FRAME_ENTRY_IPC_CHANNELS = [
  'plugins:readPanelEntry',
  'plugins:readCustomEditorEntry'
] as const
let stopActiveKillListWatch: (() => void) | null = null
const PLUGIN_MANAGEMENT_IPC_CHANNELS = [
  'plugins:readNewFileTemplate',
  'plugins:panelImage',
  'plugins:resolveGitSource',
  'plugins:install',
  'plugins:remove'
] as const
const PLUGIN_SETTINGS_IPC_CHANNELS = ['plugins:getSettings', 'plugins:setSetting'] as const
const PLUGIN_EDITOR_SAVE_HOOK_IPC_CHANNELS = ['plugins:editorSaveHook'] as const

export function parsePluginConsentArgs(args: unknown): z.infer<typeof pluginConsentRequestSchema> {
  return pluginConsentRequestSchema.parse(args)
}

const setEnabledArgsSchema = lazyZodSchema(() =>
  z.object({
    pluginKey: z.string().refine(isQualifiedPluginKey, 'invalid qualified plugin key'),
    enabled: z.boolean()
  })
)

const invokeCommandArgsSchema = lazyZodSchema(() =>
  z.object({
    pluginKey: z.string().min(1),
    commandId: z.string().min(1),
    args: z.unknown().optional(),
    /** Run only if the worker can start it within this many ms (a replacement's fallback). */
    timeoutMs: z.number().int().positive().max(60_000).optional()
  })
)

const chatLinkArgsSchema = lazyZodSchema(() =>
  z.object({ pluginKey: z.string().min(1), request: z.unknown() })
)
const logsArgsSchema = lazyZodSchema(() => z.object({ pluginKey: z.string().min(1) }))

// Preserve import compatibility; runtime RPC uses the Electron-free client-list module.
import {
  listPluginsForClients,
  readInstalledPluginManifest
} from '../../plugins/discovery/plugin-client-list'

export function registerPluginHandlers(
  store: Store,
  pluginService: PluginService,
  marketplaceServices?: PluginMarketplaceHandlerServicesSource,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  // All handlers must await startup discovery to avoid returning a pre-discovery empty list.
  ipc.handle('plugins:list', async () => listPluginsForClients(pluginService))
  ipc.handle('plugins:takeRequiredPluginFailures', () => takeRequiredPluginFailures())
  ipc.handle('plugins:getInstalledManifest', async (_event, args: unknown) => {
    const { pluginKey } = logsArgsSchema.parse(args)
    return readInstalledPluginManifest(pluginService, pluginKey)
  })
  const handleContentPacks = (channel: string, read: (arg: unknown) => unknown): void => {
    ipc.handle(channel, async (_event, arg: unknown) => {
      await pluginService.whenReady()
      return read(arg)
    })
  }
  const { contentPacks } = pluginService
  handleContentPacks('plugins:listLanguagePacks', () => contentPacks.languagePacks.list())
  handleContentPacks('plugins:listThemes', () => contentPacks.themes.list())
  handleContentPacks('plugins:listTerminalThemes', () => contentPacks.terminalThemes.list())
  handleContentPacks('plugins:listIconThemes', () => contentPacks.iconThemes.list())
  handleContentPacks('plugins:loadIconTheme', (id) =>
    typeof id === 'string' ? contentPacks.iconThemes.load(id) : null
  )
  handleContentPacks('plugins:listSyntaxes', () => contentPacks.syntaxes.list())
  handleContentPacks('plugins:loadSyntax', (id) =>
    typeof id === 'string' ? contentPacks.syntaxes.load(id) : null
  )
  ipc.handle('plugins:consent', async (_event, args: unknown) => {
    await pluginService.whenReady()
    const parsed = parsePluginConsentArgs(args)
    const { applyPluginConsent } = await import('../../plugins/activation/plugin-enablement')
    await applyPluginConsent({
      store,
      pluginService,
      pluginKey: parsed.pluginKey,
      reviewedFingerprint: parsed.reviewedFingerprint,
      decision: parsed.decision
    })
    return listPluginsForClients(pluginService)
  })

  ipc.handle('plugins:setEnabled', async (_event, args: unknown) => {
    await pluginService.whenReady()
    const parsed = setEnabledArgsSchema.parse(args)
    const { applyPluginEnablement } = await import('../../plugins/activation/plugin-enablement')
    await applyPluginEnablement({
      store,
      pluginService,
      pluginKey: parsed.pluginKey,
      enabled: parsed.enabled
    })
    return listPluginsForClients(pluginService)
  })

  stopActiveKillListWatch?.()
  stopActiveKillListWatch = null
  let frameGuestsBound: Promise<void> | null = null
  const ensurePluginFrameGuestsBound = (): Promise<void> => {
    stopActiveKillListWatch?.()
    stopActiveKillListWatch = null
    if (!frameGuestsBound) {
      const pending = import('../../plugins/panels/guest-isolation/plugin-frame-guest-sessions')
        .then(async ({ bindPluginFrameGuests, revokeUnapprovedPluginFrames }) => {
          bindPluginFrameGuests(pluginService)
          await revokeUnapprovedPluginFrames()
        })
        .catch((error: unknown) => {
          if (frameGuestsBound === pending) {
            frameGuestsBound = null
          }
          throw error
        })
      frameGuestsBound = pending
    }
    return frameGuestsBound
  }
  const hasKillListedPlugin = (): boolean =>
    pluginService
      .getDiscovered()
      .some(
        (plugin) =>
          Boolean(plugin.pluginKey) &&
          Boolean(pluginService.options.getPluginKillListEntry?.(plugin.pluginKey!))
      )
  if (hasKillListedPlugin()) {
    void ensurePluginFrameGuestsBound().catch(() => undefined)
  } else {
    stopActiveKillListWatch = pluginService.onChanged(() => {
      if (hasKillListedPlugin()) {
        void ensurePluginFrameGuestsBound().catch(() => undefined)
      }
    })
  }
  registerLazyIpcHandleGroup(
    PLUGIN_FRAME_ENTRY_IPC_CHANNELS,
    async (frameIpc) => {
      const [, { registerPluginFrameEntryHandlers }] = await Promise.all([
        ensurePluginFrameGuestsBound(),
        import('./plugin-frame-entry-ipc')
      ])
      registerPluginFrameEntryHandlers(store, pluginService, frameIpc)
    },
    ipc
  )
  registerPluginPanelPushHandlers(pluginService, ipc)
  registerPluginStatusBarHandlers(pluginService, ipc)

  registerLazyIpcHandleGroup(
    PLUGIN_EDITOR_SAVE_HOOK_IPC_CHANNELS,
    async (hookIpc) => {
      const { registerPluginEditorSaveHookHandler } = await import('./plugin-editor-save-hook-ipc')
      registerPluginEditorSaveHookHandler(hookIpc)
    },
    ipc
  )
  registerLazyIpcHandleGroup(
    PLUGIN_SETTINGS_IPC_CHANNELS,
    async (settingsIpc) => {
      const { registerPluginSettingsHandlers } = await import('./plugin-settings-ipc')
      registerPluginSettingsHandlers(pluginService, settingsIpc)
    },
    ipc
  )
  registerLazyIpcHandleGroup(
    PLUGIN_MANAGEMENT_IPC_CHANNELS,
    async (mgmtIpc) => {
      const { registerPluginManagementHandlers } = await import('./plugin-management-ipc')
      registerPluginManagementHandlers(store, pluginService, mgmtIpc)
    },
    ipc
  )

  // Renderer forwards frame host calls; main enforces capabilities and surfaces.
  ipc.handle(
    'plugins:panelAction',
    async (event, args: unknown): Promise<PluginHostCallOutcome> => {
      await pluginService.whenReady()
      return pluginService.panels.execute(rendererPanelOwner(event.sender.id), args, {
        desktop: true,
        callerWebContentsId: event.sender.id
      })
    }
  )

  // Components panels' persisted atoms; desktop only, like the guests that write them.
  ipc.handle('plugins:panelState', async (event, args: unknown) => {
    await pluginService.whenReady()
    const owner = rendererPanelOwner(event.sender.id)
    const { handlePluginPanelStateRequest } =
      await import('../../plugins/panels/panel-lifetime/plugin-panel-state')
    return handlePluginPanelStateRequest(
      {
        pluginsDataDir: getPluginsDataDir(pluginService.options.userDataPath),
        resolveComponentsPanel: (token) => pluginService.panels.componentsPanelPlugin(owner, token)
      },
      args
    )
  })

  ipc.handle('plugins:invokeCommand', async (_event, args: unknown) => {
    // Why before whenReady: the caller's deadline started when it asked, not when plugins loaded.
    const askedAt = Date.now()
    await pluginService.whenReady()
    const parsed = invokeCommandArgsSchema.parse(args)
    const startBy = parsed.timeoutMs === undefined ? undefined : askedAt + parsed.timeoutMs
    return pluginService.invokeCommand(parsed.pluginKey, parsed.commandId, parsed.args, startBy)
  })

  // Per window, its current document: aborted when a reload or crash replaces it.
  const chatDocuments = new WeakMap<Electron.WebContents, AbortController>()
  const chatDocumentOf = (sender: Electron.WebContents): AbortSignal => {
    let current = chatDocuments.get(sender)
    if (!current) {
      current = new AbortController()
      chatDocuments.set(sender, current)
      addFanoutListeners(sender, ['did-navigate', 'render-process-gone', 'destroyed'], () => {
        chatDocuments.get(sender)?.abort()
        chatDocuments.set(sender, new AbortController())
        pluginService.panelBridge.dropReveals(rendererPanelOwner(sender.id))
      })
    }
    return current.signal
  }
  ipc.handle('plugins:chatLink', async (event, args: unknown) => {
    // Why before any await: a reload from here on makes this click stale.
    const documentGone = chatDocumentOf(event.sender)
    await pluginService.whenReady()
    const parsed = chatLinkArgsSchema.parse(args)
    const { requestPluginChatLink } =
      await import('../../plugins/chat-links/plugin-chat-link-request')
    return requestPluginChatLink(
      {
        findApprovedPlugin: (key) => pluginService.findApprovedPlugin(key),
        ensureWorker: (plugin) => pluginService.eventDelivery.ensureWorker(plugin),
        grantedCapabilities: (key) => pluginService.getGrantedCapabilities(key),
        reveal: (target, payload) =>
          pluginService.panelBridge.reveal(
            { ...target, ownerKey: rendererPanelOwner(event.sender.id) },
            payload
          ),
        log: (key) => (line) => pluginService.captureLog(key)('warn', line)
      },
      parsed.pluginKey,
      parsed.request,
      documentGone
    )
  })

  ipc.handle('plugins:getLogs', async (_event, args: unknown) => {
    const parsed = logsArgsSchema.parse(args)
    return pluginService.getLogs(parsed.pluginKey)
  })

  ipc.handle('plugins:refresh', async () => {
    await pluginService.refresh()
    return listPluginsForClients(pluginService)
  })
  if (marketplaceServices) {
    registerLazyPluginMarketplaceHandlers(
      pluginService,
      marketplaceServices,
      () => store.getSettings(),
      async (pluginKey, reviewedFingerprint) => {
        const { applyPluginConsent } = await import('../../plugins/activation/plugin-enablement')
        await applyPluginConsent({
          store,
          pluginService,
          pluginKey,
          reviewedFingerprint,
          decision: 'approve'
        })
      },
      ipc
    )
  }
}
