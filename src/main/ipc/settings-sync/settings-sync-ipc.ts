import { app, ipcMain, nativeTheme, type IpcMainInvokeEvent } from 'electron'
import type { Store } from '../../persistence/loading-store/store'
import type { AgentAwakeService } from '../../power/agent-awake-service'
import type { KeybindingService } from '../../keybindings/keybinding-service'
import type { OrcaAccountService } from '../../orca-profiles/orca-account-service'
import { onOrcaCloudSessionInvalidated } from '../../orca-profiles/cloud-session/profile-cloud-session-invalidation'
import { broadcastKeybindingsChanged } from '../../keybindings/keybindings-broadcast'
import { isTrustedUIRendererMainFrame, sendToTrustedUIRenderer } from '../ui'
import { applySettingsUpdateSideEffects } from '../settings/settings-update-side-effects'
import { SettingsSyncService } from '../../settings-sync/settings-sync-service'
import {
  SETTINGS_SYNC_CATEGORIES,
  SETTINGS_SYNC_STATUS_CHANGED_CHANNEL,
  type SettingsSyncCategories,
  type SettingsSyncStatus,
  type SettingsSyncStrategy
} from '../../../shared/settings-sync/settings-sync-types'

function isValidStrategy(raw: unknown): raw is SettingsSyncStrategy {
  return (
    raw === 'merge-prefer-cloud' ||
    raw === 'merge-prefer-local' ||
    raw === 'use-cloud' ||
    raw === 'use-local'
  )
}

function isPlainRecord(raw: unknown): raw is Record<string, unknown> {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw)
}

function assertTrustedSender(event: IpcMainInvokeEvent): void {
  if (!isTrustedUIRendererMainFrame(event)) {
    throw new Error('unauthorized_sender')
  }
}

function broadcastSettingsSyncStatus(status: SettingsSyncStatus): void {
  sendToTrustedUIRenderer(SETTINGS_SYNC_STATUS_CHANGED_CHANNEL, status)
}

export function registerSettingsSyncHandlers(args: {
  store: Store
  orcaAccount: OrcaAccountService
  agentAwakeService?: AgentAwakeService
  keybindings?: KeybindingService
}): SettingsSyncService {
  const { store, orcaAccount, agentAwakeService, keybindings } = args
  const service = new SettingsSyncService({
    store,
    orcaAccount,
    keybindings,
    userDataPath: app.getPath('userData'),
    isPackaged: app.isPackaged,
    onStatusChanged: broadcastSettingsSyncStatus,
    applySideEffects: async ({ patch, before, after, keybindingSnapshot }) => {
      if (patch.theme) {
        nativeTheme.themeSource = patch.theme
      }
      // Never mutate user-global external CLI configs (~/.claude/*, hooks) during background sync.
      const { disabledTuiAgents: _skipHooks, ...safeSideEffectPatch } = patch
      await applySettingsUpdateSideEffects({
        store,
        agentAwakeService,
        sanitizedArgs: safeSideEffectPatch,
        before,
        result: after,
        skipExternalCliSideEffects: true
      })
      if ('appIcon' in patch && before.appIcon !== after.appIcon) {
        const { applyAppIcon } = await import('../../window/desktop-integration/app-icon')
        applyAppIcon(after.appIcon)
      }
      if (keybindingSnapshot) {
        broadcastKeybindingsChanged(keybindingSnapshot)
      }
    }
  })

  service.start()

  const onFocus = (): void => service.notifyWindowFocused()
  app.on('browser-window-focus', onFocus)
  const unsubscribeInvalidation = onOrcaCloudSessionInvalidated(() => {
    service.accountChanged()
  })
  app.once('will-quit', () => {
    app.removeListener('browser-window-focus', onFocus)
    unsubscribeInvalidation()
    service.dispose()
  })

  ipcMain.handle('settingsSync:getStatus', (event) => {
    assertTrustedSender(event)
    return service.getStatusAsync()
  })

  ipcMain.handle('settingsSync:enable', (event, payload?: { strategy?: unknown }) => {
    assertTrustedSender(event)
    const rawStrategy = payload?.strategy
    if (rawStrategy !== undefined) {
      if (!isValidStrategy(rawStrategy)) {
        throw new Error('Invalid settings sync strategy')
      }
      return service.enable(rawStrategy)
    }
    return service.enable()
  })

  ipcMain.handle('settingsSync:cancelFirstSync', (event) => {
    assertTrustedSender(event)
    return service.cancelFirstSync()
  })

  ipcMain.handle('settingsSync:disable', (event) => {
    assertTrustedSender(event)
    return service.disable()
  })

  ipcMain.handle('settingsSync:syncNow', (event) => {
    assertTrustedSender(event)
    return service.syncNow()
  })

  ipcMain.handle('settingsSync:setCategories', (event, payload: unknown) => {
    assertTrustedSender(event)
    if (!isPlainRecord(payload)) {
      throw new Error('Invalid settings sync categories')
    }
    const patch: Partial<SettingsSyncCategories> = {}
    for (const cat of SETTINGS_SYNC_CATEGORIES) {
      const value = payload[cat]
      if (typeof value === 'boolean') {
        patch[cat] = value
      }
    }
    return service.setCategories(patch)
  })

  ipcMain.handle('settingsSync:undoLastSync', (event) => {
    assertTrustedSender(event)
    return service.undoLastSync()
  })

  ipcMain.handle('settingsSync:clearCloud', (event) => {
    assertTrustedSender(event)
    return service.clearCloud()
  })

  return service
}
