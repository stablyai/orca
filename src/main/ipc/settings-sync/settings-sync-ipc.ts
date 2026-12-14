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
  type SettingsSyncConflictChoice,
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

function parseResolutions(raw: unknown): Record<string, SettingsSyncConflictChoice> {
  if (!isPlainRecord(raw)) {
    throw new Error('Invalid settings sync conflict resolutions')
  }
  const out: Record<string, SettingsSyncConflictChoice> = {}
  for (const [k, v] of Object.entries(raw)) {
    if (k.length > 450) {
      continue
    }
    if (v === 'local' || v === 'cloud') {
      out[k] = v
    }
  }
  return out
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
  let cleanupListeners: (() => void) | null = null
  const service = new SettingsSyncService({
    store,
    orcaAccount,
    keybindings,
    userDataPath: app.getPath('userData'),
    isPackaged: app.isPackaged,
    onStatusChanged: broadcastSettingsSyncStatus,
    onDispose: () => {
      cleanupListeners?.()
      cleanupListeners = null
    },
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
      if (
        'appIcon' in patch &&
        before.appIcon !== after.appIcon &&
        (after.appIcon === 'classic' || after.appIcon === 'watercolor' || after.appIcon === 'blue')
      ) {
        const { applyBuiltInAppIcon } =
          await import('../../window/desktop-integration/built-in-app-icon')
        applyBuiltInAppIcon(after.appIcon)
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
    void service.accountChanged()
  })
  cleanupListeners = () => {
    app.removeListener('browser-window-focus', onFocus)
    unsubscribeInvalidation()
  }

  ipcMain.handle('settingsSync:getStatus', (event) => {
    assertTrustedSender(event)
    return service.getStatusAsync()
  })

  ipcMain.handle(
    'settingsSync:enable',
    (event, payload?: { strategy?: unknown; resolutions?: unknown; reviewed?: unknown }) => {
      assertTrustedSender(event)
      const rawStrategy = payload?.strategy
      if (rawStrategy !== undefined && !isValidStrategy(rawStrategy)) {
        throw new Error('Invalid settings sync strategy')
      }
      const resolutions =
        payload?.resolutions !== undefined ? parseResolutions(payload.resolutions) : undefined
      let reviewed:
        | { remoteSyncGeneration: number; remoteRevision: number; localFingerprint: string }
        | undefined
      if (payload?.reviewed !== undefined) {
        if (
          !isPlainRecord(payload.reviewed) ||
          typeof payload.reviewed.remoteSyncGeneration !== 'number' ||
          !Number.isSafeInteger(payload.reviewed.remoteSyncGeneration) ||
          typeof payload.reviewed.remoteRevision !== 'number' ||
          !Number.isSafeInteger(payload.reviewed.remoteRevision) ||
          typeof payload.reviewed.localFingerprint !== 'string'
        ) {
          throw new Error('Invalid settings sync review binding')
        }
        reviewed = {
          remoteSyncGeneration: payload.reviewed.remoteSyncGeneration,
          remoteRevision: payload.reviewed.remoteRevision,
          localFingerprint: payload.reviewed.localFingerprint
        }
      }
      return service.enable({
        ...(rawStrategy !== undefined ? { strategy: rawStrategy } : {}),
        ...(resolutions ? { resolutions } : {}),
        ...(reviewed ? { reviewed } : {})
      })
    }
  )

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

  ipcMain.handle('settingsSync:resolveConflicts', (event, payload: unknown) => {
    assertTrustedSender(event)
    return service.resolveConflicts(parseResolutions(payload))
  })

  ipcMain.handle('settingsSync:setIgnoredKeys', (event, payload: unknown) => {
    assertTrustedSender(event)
    if (
      !Array.isArray(payload) ||
      !payload.every((item): item is string => typeof item === 'string')
    ) {
      throw new Error('Invalid ignored keys list')
    }
    return service.setIgnoredKeys(payload)
  })

  ipcMain.handle('settingsSync:setDeviceLabel', (event, payload: unknown) => {
    assertTrustedSender(event)
    if (payload !== null && typeof payload !== 'string') {
      throw new Error('Invalid device label')
    }
    return service.setDeviceLabel(payload)
  })

  ipcMain.handle('settingsSync:undoLastSync', (event) => {
    assertTrustedSender(event)
    return service.undoLastSync()
  })

  ipcMain.handle('settingsSync:listBackups', (event) => {
    assertTrustedSender(event)
    return service.listBackups()
  })

  ipcMain.handle('settingsSync:restoreBackup', (event, payload: unknown) => {
    assertTrustedSender(event)
    if (
      !isPlainRecord(payload) ||
      typeof payload.backupId !== 'string' ||
      (payload.mode !== 'pause' && payload.mode !== 'push')
    ) {
      throw new Error('Invalid backup restore request')
    }
    return service.restoreBackup({ backupId: payload.backupId, mode: payload.mode })
  })

  ipcMain.handle('settingsSync:listCloudHistory', (event) => {
    assertTrustedSender(event)
    return service.listCloudHistory()
  })

  ipcMain.handle('settingsSync:restoreCloudRevision', (event, payload: unknown) => {
    assertTrustedSender(event)
    if (
      !isPlainRecord(payload) ||
      typeof payload.revision !== 'number' ||
      !Number.isSafeInteger(payload.revision) ||
      payload.revision < 1 ||
      (payload.mode !== 'pause' && payload.mode !== 'push')
    ) {
      throw new Error('Invalid cloud revision restore request')
    }
    return service.restoreCloudRevision({ revision: payload.revision, mode: payload.mode })
  })

  ipcMain.handle('settingsSync:clearCloud', (event) => {
    assertTrustedSender(event)
    return service.clearCloud()
  })

  return service
}
