import { BrowserWindow, ipcMain } from 'electron'
import type { Store } from '../../persistence/loading-store/store'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { dashboardBotHiddenUpdate } from '../../../shared/bots-global-settings'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import {
  isPerfNoticeOff,
  PERF_NOTICE_IDS,
  type PerfNoticeId,
  withPerfNoticeOff
} from '../../../shared/perf-notices/perf-notice-settings'
import { registerLazySettingsImportAndAppIconHandlers } from './lazy-settings-import-and-app-icon-ipc'
import type { AgentAwakeService } from '../../power/agent-awake-service'
import { applyAutomaticUpdatesSetting } from '../../updater/updater-service-slot'
import { readSettingsWithRuntimeEnvironmentPreference } from '../runtime-environments/catalog/runtime-environment-preference'
import { getRuntimeEnvironmentRegistryRoot } from '../runtime-environments/catalog/runtime-environment-registry-root'
import { keepMainRecordedPREntries } from '../../github/pull-requests/refresh/main-recorded-pr-entries'
import {
  sharedCodexServersEnabled,
  withEffectiveSharedCodexServersSetting
} from '../../codex/app-server/shared-servers/codex-shared-server-rollout'

const registryRoot = getRuntimeEnvironmentRegistryRoot

export function registerSettingsHandlers(
  store: Store,
  agentAwakeService?: AgentAwakeService
): void {
  registerLazySettingsImportAndAppIconHandlers(store)
  ipcMain.handle(
    'agentAwake:getStatus',
    () => agentAwakeService?.getStatus() ?? { mode: 'off', active: false }
  )
  agentAwakeService?.subscribe?.((status) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) {
        window.webContents.send('agentAwake:changed', status)
      }
    }
  })

  store.onSettingsChanged((updates, settings, originWebContentsId) => {
    if ('automaticUpdateMode' in updates || 'automaticUpdates' in updates) {
      applyAutomaticUpdatesSetting()
    }
    const rendererUpdates =
      'experimentalSharedCodexServers' in updates ||
      'experimentalSharedCodexServersUserSet' in updates
        ? { ...updates, experimentalSharedCodexServers: sharedCodexServersEnabled(settings) }
        : updates
    for (const window of BrowserWindow.getAllWindows()) {
      const isOrigin =
        originWebContentsId !== undefined && window.webContents.id === originWebContentsId
      if (!window.isDestroyed() && !isOrigin) {
        window.webContents.send('settings:changed', rendererUpdates)
      }
    }
  })

  const readSettings = async (): Promise<GlobalSettings> =>
    withEffectiveSharedCodexServersSetting(
      await readSettingsWithRuntimeEnvironmentPreference(store, registryRoot())
    )
  ipcMain.handle('settings:get', readSettings)

  ipcMain.handle(
    'settings:set-perf-notice-off',
    (_event, args: { id: PerfNoticeId; off: boolean }) => {
      if (!args || !PERF_NOTICE_IDS.includes(args.id) || typeof args.off !== 'boolean') {
        throw new Error('Invalid performance notice preference')
      }
      const current = store.getSettings()
      if (isPerfNoticeOff(current, args.id) !== args.off) {
        // The same broadcast updates the sender and peers even if the sender never receives the reply.
        store.updateSettings(
          { perfNoticesOff: withPerfNoticeOff(current, args.id, args.off) },
          { notifyListeners: true }
        )
      }
    }
  )

  ipcMain.handle(
    'settings:set-dashboard-bot-hidden',
    (_event, args: { key: string; hidden: boolean }) => {
      if (
        !args ||
        typeof args.key !== 'string' ||
        !args.key ||
        args.key.length > 4_096 ||
        typeof args.hidden !== 'boolean'
      ) {
        throw new Error('Invalid dashboard Bot preference')
      }
      const updates = dashboardBotHiddenUpdate(store.getSettings(), args.key, args.hidden)
      if (updates) {
        store.updateSettings(updates, { notifyListeners: true })
      }
    }
  )

  ipcMain.handle(
    'settings:update-pr-bot-author-override',
    async (event, args: { author: string; isBot: boolean }) => {
      const { applyPRBotAuthorOverride } =
        await import('../../../shared/source-control/review-comments/pr-bot-author-overrides')
      const current = store.getSettings().prBotAuthorOverrides
      const next = applyPRBotAuthorOverride(current, args.author, args.isBot)
      store.updateSettings(
        { prBotAuthorOverrides: next },
        { notifyListeners: true, originWebContentsId: event.sender.id }
      )
      return withEffectiveSharedCodexServersSetting(store.getSettings())
    }
  )

  // PTYs can bind before hydration; transport authority selection needs persisted settings synchronously.
  ipcMain.on('settings:get-sync', async (event) => {
    event.returnValue = await readSettings()
  })

  ipcMain.handle('settings:set', async (event, args: Partial<GlobalSettings>) => {
    const { handleSettingsSet } = await import('./settings-set-handler')
    const { sanitizedArgs, before, result } = await handleSettingsSet(
      store,
      agentAwakeService,
      event,
      args
    )
    if ('appIcon' in sanitizedArgs && before.appIcon !== result.appIcon) {
      const { applyAppIcon } = await import('../../window/desktop-integration/app-icon')
      applyAppIcon(result.appIcon)
    }
    if ('aiVaultSearch' in sanitizedArgs) {
      const { applySessionSearchSettingsChange } =
        await import('../../ai-vault-search/session-search-enablement')
      applySessionSearchSettingsChange(before, result)
    }
    return withEffectiveSharedCodexServersSetting(store.getSettings())
  })

  ipcMain.handle(
    'settings:set-active-runtime-environment-preference',
    async (event, args: { environmentId?: unknown }): Promise<GlobalSettings> => {
      const requestedEnvironmentId = args?.environmentId
      if (requestedEnvironmentId !== null && typeof requestedEnvironmentId !== 'string') {
        throw new Error('Invalid default host for new projects')
      }
      const requestedId = requestedEnvironmentId?.trim() || null
      let environmentId: string | null = null
      if (requestedId !== null) {
        const { resolveEnvironment } =
          await import('../../../shared/remote-runtime/host-store/runtime-environment-store')
        environmentId = (await resolveEnvironment(registryRoot(), requestedId)).id
      }
      return withEffectiveSharedCodexServersSetting(
        store.updateSettings(
          { activeRuntimeEnvironmentId: environmentId },
          { notifyListeners: true, originWebContentsId: event.sender.id }
        )
      )
    }
  )

  ipcMain.handle('settings:listFonts', async () => {
    const { listSystemFontFamilies } = await import('../../window/desktop-integration/system-fonts')
    return listSystemFontFamilies()
  })

  ipcMain.handle('cache:getGitHub', () => {
    return store.getGitHubCache()
  })

  ipcMain.handle('cache:setGitHub', (_event, args: { cache: PersistedState['githubCache'] }) => {
    store.setGitHubCache(keepMainRecordedPREntries(store, args.cache, store.getGitHubCache()))
  })
}
