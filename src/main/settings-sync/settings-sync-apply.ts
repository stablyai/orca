import type { Store } from '../persistence/loading-store/store'
import type { KeybindingService } from '../keybindings/keybinding-service'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import type { PersistedUIState } from '../../shared/orca-profiles/persisted-ui-state-types'
import type { KeybindingFileSnapshot } from '../../shared/keybindings/types'
import type {
  SettingsSyncCategories,
  SettingsSyncPayload
} from '../../shared/settings-sync/settings-sync-types'
import {
  buildLocalPatchFromPayload,
  extractPortablePayload
} from '../../shared/settings-sync/settings-sync-allowlist'
import { deepEqualSyncValue } from '../../shared/settings-sync/settings-sync-merge'
import { readSyncableKeybindings, writeSyncedKeybindings } from './settings-sync-keybindings-io'
import type { SettingsSyncBackupRecord } from './settings-sync-state-store'
import { extractLocalSyncPayload, payloadSha256 } from './settings-sync-status-and-errors'
import {
  assertSameAccount,
  type ConnectedCloudContext,
  type SettingsSyncSessionHost
} from './settings-sync-session'

export type SettingsSyncSideEffectApplier = (args: {
  patch: Partial<GlobalSettings>
  before: GlobalSettings
  after: GlobalSettings
  keybindingSnapshot: KeybindingFileSnapshot | null
}) => Promise<void>

export type ApplyPayloadHost = {
  readonly store: Pick<Store, 'getSettings' | 'updateSettings' | 'getUI' | 'updateUI'>
  readonly keybindings?: Pick<KeybindingService, 'getSnapshot' | 'getPath' | 'reload'>
  readonly sessionHost: SettingsSyncSessionHost
  readonly getCategories: () => SettingsSyncCategories
  readonly saveBackupRecord: (backup: SettingsSyncBackupRecord) => Promise<void>
  readonly setApplyingRemote: (applying: boolean) => void
  readonly refreshUiFingerprint: () => void
  readonly applySideEffects?: SettingsSyncSideEffectApplier
}

export type ApplyPayloadResult = {
  readonly appliedKeys: string[]
  readonly postApplyHash: string | null
  readonly appliedCategories: SettingsSyncCategories
  readonly hadConcurrentLocalEdit: boolean
}

export async function applyPayloadLocally(
  host: ApplyPayloadHost,
  ctx: ConnectedCloudContext,
  remotePayload: SettingsSyncPayload,
  options: {
    saveBackup: boolean
    revision?: number
    categoriesOverride?: SettingsSyncCategories
    expectedLocalBefore?: SettingsSyncPayload
  }
): Promise<ApplyPayloadResult> {
  assertSameAccount(host.sessionHost, ctx)
  const currentSettings = host.store.getSettings()
  const currentUi = host.store.getUI()
  const kbRead = readSyncableKeybindings(host.keybindings)
  const baseCategories = options.categoriesOverride ?? host.getCategories()
  const effectiveCategories: SettingsSyncCategories = kbRead.ok
    ? { ...baseCategories }
    : { ...baseCategories, keybindings: false }

  const patch = buildLocalPatchFromPayload({
    remotePayload,
    currentSettings,
    currentUi,
    currentKeybindings: kbRead.ok ? kbRead.payload : undefined,
    categories: effectiveCategories
  })

  let hadConcurrentLocalEdit = false
  let settingsPatch = patch.settingsPatch
  let uiPatch = patch.uiPatch
  let keybindingsPatch = patch.keybindingsPatch
  let appliedKeys = patch.appliedKeys

  if (options.expectedLocalBefore) {
    const currentExtracted = extractPortablePayload({
      settings: currentSettings,
      ui: currentUi,
      keybindings: kbRead.ok ? kbRead.payload : undefined,
      categories: effectiveCategories
    })
    const filteredSettings: Record<string, unknown> = {}
    const skippedConcurrent = new Set<string>()
    for (const [k, v] of Object.entries(settingsPatch)) {
      const compareKey = k === 'keepComputerAwakeWhileAgentsRun' ? 'computerAwakeMode' : k
      const beforeVal = options.expectedLocalBefore.settings[compareKey]
      const nowVal = currentExtracted.settings[compareKey]
      if (!deepEqualSyncValue(beforeVal, nowVal)) {
        hadConcurrentLocalEdit = true
        skippedConcurrent.add(`settings.${compareKey}`)
        continue
      }
      filteredSettings[k] = v
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: filteredSettings is a strict subset of already-validated settingsPatch.
    settingsPatch = filteredSettings as Partial<GlobalSettings>

    const filteredUi: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(uiPatch)) {
      const beforeVal = options.expectedLocalBefore.ui?.[k]
      const nowVal = currentExtracted.ui?.[k]
      if (!deepEqualSyncValue(beforeVal, nowVal)) {
        hadConcurrentLocalEdit = true
        skippedConcurrent.add(`ui.${k}`)
        continue
      }
      filteredUi[k] = v
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: filteredUi is a strict subset of already-validated uiPatch.
    uiPatch = filteredUi as Partial<PersistedUIState>

    if (
      keybindingsPatch !== null &&
      !deepEqualSyncValue(options.expectedLocalBefore.keybindings, currentExtracted.keybindings)
    ) {
      hadConcurrentLocalEdit = true
      keybindingsPatch = null
      skippedConcurrent.add('keybindings')
    }
    if (skippedConcurrent.size > 0) {
      appliedKeys = appliedKeys.filter((key) => !skippedConcurrent.has(key))
    }
  }

  const hasSettingsPatch = Object.keys(settingsPatch).length > 0
  const hasUiPatch = Object.keys(uiPatch).length > 0
  const hasKeybindingsPatch = keybindingsPatch !== null
  if (!hasSettingsPatch && !hasUiPatch && !hasKeybindingsPatch) {
    return {
      appliedKeys: [],
      postApplyHash: null,
      appliedCategories: effectiveCategories,
      hadConcurrentLocalEdit
    }
  }

  if (options.saveBackup) {
    const { payload: prePullLocal, effectiveCategories: backupCategories } =
      extractLocalSyncPayload({
        store: host.store,
        keybindings: host.keybindings,
        categories: host.getCategories()
      })
    await host.saveBackupRecord({
      createdAt: Date.now(),
      revision: options.revision ?? 0,
      payload: prePullLocal,
      categories: { ...backupCategories }
    })
    assertSameAccount(host.sessionHost, ctx)
  }

  const before = currentSettings
  let after = before
  let keybindingSnapshot: KeybindingFileSnapshot | null = null

  host.setApplyingRemote(true)
  try {
    if (hasSettingsPatch) {
      after = host.store.updateSettings(settingsPatch, { notifyListeners: true })
    }
    if (hasUiPatch) {
      host.store.updateUI(uiPatch)
      host.refreshUiFingerprint()
    }
  } finally {
    // Clear immediately after synchronous store mutations so user edits during async disk I/O are never dropped.
    host.setApplyingRemote(false)
  }

  let finalAppliedCategories = effectiveCategories
  let finalAppliedKeys = appliedKeys
  if (keybindingsPatch !== null) {
    keybindingSnapshot = await writeSyncedKeybindings(host.keybindings, keybindingsPatch)
    if (keybindingSnapshot === null) {
      // File became unreadable on disk: do not record unapplied cloud keybindings in baseSnapshot.
      finalAppliedCategories = { ...effectiveCategories, keybindings: false }
      finalAppliedKeys = finalAppliedKeys.filter((key) => key !== 'keybindings')
    }
  }

  const postApplyHash = payloadSha256(
    extractLocalSyncPayload({
      store: host.store,
      keybindings: host.keybindings,
      categories: host.getCategories()
    }).payload
  )

  if (host.applySideEffects && !host.sessionHost.isDisposed()) {
    await host.applySideEffects({
      patch: settingsPatch,
      before,
      after,
      keybindingSnapshot
    })
  }
  return {
    appliedKeys: finalAppliedKeys,
    postApplyHash,
    appliedCategories: finalAppliedCategories,
    hadConcurrentLocalEdit
  }
}
