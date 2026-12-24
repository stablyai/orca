import { app, BrowserWindow, ipcMain, nativeTheme } from 'electron'
import { AGENT_HOOK_NOTICE_CHANNEL } from '../../../shared/agent-hook-listener/configuration/agent-hook-notice'
import type { Store } from '../../persistence/loading-store/store'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import {
  isPerfNoticeOff,
  PERF_NOTICE_IDS,
  type PerfNoticeId,
  withPerfNoticeOff
} from '../../../shared/perf-notices/perf-notice-settings'
import type { CheckoutGroupDisplayNameUpdate } from '../../../shared/project/grouping/checkout-group-display-names'
import { createCheckoutGroupNameWriter } from '../../persistence/applying-settings/checkout-group-name-writer'
import { registerLazySettingsImportAndAppIconHandlers } from './lazy-settings-import-and-app-icon-ipc'
import type { AgentAwakeService } from '../../power/agent-awake-service'
import { normalizeComputerAwakeMode } from '../../../shared/app-lifecycle/computer-awake-mode'
import { applyAutomaticUpdatesSetting } from '../../updater/updater-service-slot'
import { readSettingsWithRuntimeEnvironmentPreference } from '../runtime-environments/catalog/runtime-environment-preference'
import { getRuntimeEnvironmentRegistryRoot } from '../runtime-environments/catalog/runtime-environment-registry-root'
import { keepMainRecordedPREntries } from '../../github/pull-requests/refresh/main-recorded-pr-entries'
import {
  sharedCodexServersEnabled,
  withEffectiveSharedCodexServersSetting
} from '../../codex/app-server/shared-servers/codex-shared-server-rollout'
import { registerSettingsGetSyncHandler } from './settings-get-sync-handler'
import {
  onSettingsFileApplied,
  onSettingsFileStatusChanged,
  readSettingsFileStatus
} from '../../settings-file/settings-file-ipc'
import { settingsFileFor } from '../../settings-file/settings-file-startup'
import { managedAgentHookEvents } from '../../agent-hooks/installation/managed-agent-hook-status-report'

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
  ipcMain.handle('agentAwake:needsScreenOn', () => agentAwakeService?.needsScreenOn() ?? false)
  agentAwakeService?.subscribe?.((status) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) {
        window.webContents.send('agentAwake:changed', status)
      }
    }
  })

  managedAgentHookEvents.on('changed', () => {
    for (const window of BrowserWindow.getAllWindows()) {
      try {
        window.webContents.send('agentHooks:changed')
      } catch {
        // A closing window must not fail the hook change or hide it from the others.
      }
    }
  })

  store.onSettingsChanged((updates, settings, originWebContentsId) => {
    if ('automaticUpdateMode' in updates || 'automaticUpdates' in updates) {
      applyAutomaticUpdatesSetting()
    }
    const modeChanged =
      'computerAwakeMode' in updates || 'keepComputerAwakeWhileAgentsRun' in updates
    if ('keepScreenOn' in updates || modeChanged) {
      agentAwakeService?.applySettings({
        ...('keepScreenOn' in updates ? { keepScreenOn: updates.keepScreenOn === true } : {}),
        ...(modeChanged
          ? {
              mode: normalizeComputerAwakeMode(
                updates.computerAwakeMode ?? settings.computerAwakeMode,
                updates.keepComputerAwakeWhileAgentsRun ?? settings.keepComputerAwakeWhileAgentsRun
              )
            }
          : {})
      })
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

  // A paired enable is visible in memory before the writer can confirm or roll it back.
  const pendingRailSaves = new Set<Promise<GlobalSettings>>()
  const readSettledSettings = async (): Promise<GlobalSettings> => {
    while (pendingRailSaves.size) {
      await Promise.allSettled(pendingRailSaves)
    }
    return withEffectiveSharedCodexServersSetting(store.getSettings())
  }
  ipcMain.handle('settings:get', async () => {
    await readSettingsWithRuntimeEnvironmentPreference(store, registryRoot())
    return readSettledSettings()
  })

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

  const saveCheckoutGroupName = createCheckoutGroupNameWriter(store)
  ipcMain.handle(
    'settings:set-checkout-group-display-name',
    (_event, args: CheckoutGroupDisplayNameUpdate) => saveCheckoutGroupName(args)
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
      return readSettledSettings()
    }
  )

  // PTYs can bind before hydration; transport authority selection needs persisted settings synchronously.
  registerSettingsGetSyncHandler(async () =>
    withEffectiveSharedCodexServersSetting(
      await readSettingsWithRuntimeEnvironmentPreference(store, registryRoot())
    )
  )

  ipcMain.handle('settings:set', async (event, args: Partial<GlobalSettings>) => {
    const [{ handleSettingsSet }, { applySettingsUpdateSideEffects }] = await Promise.all([
      import('./settings-set-handler'),
      import('./settings-update-side-effects')
    ])
    const { sanitizedArgs, before, result, hookResult } = await handleSettingsSet(
      store,
      agentAwakeService,
      event,
      args,
      pendingRailSaves,
      {
        confirmDisablePasswordReauth: async () =>
          (
            await import('../../browser-passwords/browser-password-reauth')
          ).confirmBrowserPasswordOwner('turn off saved password fill authentication', {
            always: true
          }),
        onThemeChanged: (theme) => {
          nativeTheme.themeSource = theme
        },
        applySideEffects: applySettingsUpdateSideEffects
      }
    )
    if (hookResult) {
      const { noteAgentHookSettingsEdit } =
        await import('../../agent-hooks/installation/first-cli-launch-hook-notice')
      const turnedOn = sanitizedArgs.agentStatusHooksEnabled === true
      const finish = noteAgentHookSettingsEdit(store, before, result, turnedOn)
      void hookResult.then((statuses) =>
        finish(statuses, (next) => {
          if (!event.sender.isDestroyed()) {
            event.sender.send(AGENT_HOOK_NOTICE_CHANNEL, next)
          }
        })
      )
    }
    if ('appIcon' in sanitizedArgs && before.appIcon !== result.appIcon) {
      const { applyAppIcon } = await import('../../window/desktop-integration/app-icon')
      applyAppIcon(result.appIcon)
    }
    if ('aiVaultSearch' in sanitizedArgs) {
      const { applySessionSearchSettingsChange } =
        await import('../../ai-vault-search/session-search-enablement')
      applySessionSearchSettingsChange(before, result)
    }
    return readSettledSettings()
  })

  ipcMain.handle('settings:file-status', (_event, args?: { create?: unknown }) =>
    readSettingsFileStatus(store, args)
  )
  onSettingsFileApplied(store, async ({ updates, before, result }) => {
    if ('theme' in updates) {
      nativeTheme.themeSource = result.theme
    }
    const { applySettingsUpdateSideEffects } = await import('./settings-update-side-effects')
    await applySettingsUpdateSideEffects({ store, sanitizedArgs: updates, before, result })
  })
  onSettingsFileStatusChanged(store, (status) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) {
        window.webContents.send('settings:file-status-changed', status)
      }
    }
  })
  const settingsFile = settingsFileFor(store)
  if (settingsFile) {
    // Covers folders whose file watch does not report edits, such as network homes.
    app.on('browser-window-focus', () => void settingsFile.refresh().catch(() => {}))
  }

  ipcMain.handle('settings:set-agent-hook-enabled', async (_event, args: unknown) => {
    const { setAgentHookRow } =
      await import('../../agent-hooks/installation/agent-hook-enable-result')
    return setAgentHookRow(store, args)
  })

  ipcMain.handle('settings:get-agent-hook-rows', async (_event, agents: unknown) => {
    const { readAgentHookRows } =
      await import('../../agent-hooks/installation/agent-hook-enable-result')
    return readAgentHookRows(store, agents)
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
      store.updateSettings(
        { activeRuntimeEnvironmentId: environmentId },
        { notifyListeners: true, originWebContentsId: event.sender.id }
      )
      return readSettledSettings()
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
