import type { Store } from '../persistence/loading-store/store'
import type { KeybindingService } from '../keybindings/keybinding-service'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import type { KeybindingFileSnapshot } from '../../shared/keybindings/types'
import type {
  SettingsSyncBackupSummary,
  SettingsSyncCategories,
  SettingsSyncPayload
} from '../../shared/settings-sync/settings-sync-types'
import { buildLocalPatchFromPayload } from '../../shared/settings-sync/settings-sync-allowlist'
import { readSyncableKeybindings, writeSyncedKeybindings } from './settings-sync-keybindings-io'
import type { SettingsSyncBackupRecord } from './settings-sync-state-store'
import { extractLocalSyncPayload, payloadSha256 } from './settings-sync-status-and-errors'
import {
  assertSameAccount,
  type ConnectedCloudContext,
  type SettingsSyncSessionHost
} from './settings-sync-session'
import { filterConcurrentEdits } from './settings-sync-concurrent-filter'

export type SettingsSyncSideEffectApplier = (args: {
  patch: Partial<GlobalSettings>
  before: GlobalSettings
  after: GlobalSettings
  keybindingSnapshot: KeybindingFileSnapshot | null
}) => Promise<void>

export type ApplyPayloadHost = {
  readonly store: Pick<Store, 'getSettings' | 'updateSettings' | 'getUI' | 'updateUI'> & {
    readonly flushPendingOrThrowAsync?: (options?: {
      drainToStableGeneration?: boolean
      trackedOnly?: boolean
    }) => Promise<void>
    readonly flushOrThrow?: () => void | Promise<void>
  }
  readonly keybindings?: Pick<KeybindingService, 'getSnapshot' | 'getPath' | 'reload'>
  readonly sessionHost: SettingsSyncSessionHost
  readonly getCategories: () => SettingsSyncCategories
  readonly getIgnoredKeys: () => readonly string[]
  readonly getLocalChangeGeneration: () => number
  readonly hasPendingDiskFlush?: () => boolean
  readonly setPendingDiskFlush?: (pending: boolean) => void
  readonly saveBackupRecord: (
    backup: SettingsSyncBackupRecord,
    meta: { reason: SettingsSyncBackupSummary['reason']; pinned: boolean; changedKeyCount: number }
  ) => Promise<void>
  readonly setApplyingRemote: (applying: boolean) => void
  readonly setApplyingKeybindings?: (applying: boolean) => void
  readonly refreshUiFingerprint: () => void
  readonly applySideEffects?: SettingsSyncSideEffectApplier
}

export type ApplyPayloadResult = {
  readonly appliedKeys: string[]
  readonly skippedKeys: string[]
  readonly concurrentSkippedKeys: string[]
  readonly postApplyHash: string | null
  readonly appliedCategories: SettingsSyncCategories
  readonly hadConcurrentLocalEdit: boolean
}

export async function flushSyncStoreOrThrow(store: ApplyPayloadHost['store']): Promise<void> {
  if (store.flushPendingOrThrowAsync) {
    await store.flushPendingOrThrowAsync({ drainToStableGeneration: false, trackedOnly: true })
  } else if (store.flushOrThrow) {
    await store.flushOrThrow()
  }
}

export async function applyPayloadLocally(
  host: ApplyPayloadHost,
  ctx: ConnectedCloudContext | null,
  remotePayload: SettingsSyncPayload,
  options: {
    saveBackup: boolean
    backupReason?: SettingsSyncBackupSummary['reason']
    pinnedBackup?: boolean
    revision?: number
    syncGeneration?: number
    categoriesOverride?: SettingsSyncCategories
    ignoredKeysOverride?: readonly string[]
    expectedLocalBefore?: SettingsSyncPayload
    replaceAll?: boolean
    assertOfflineFence?: () => void
  }
): Promise<ApplyPayloadResult> {
  const assertCanProceed = (): void => {
    if (ctx) {
      assertSameAccount(host.sessionHost, ctx)
    } else {
      options.assertOfflineFence?.()
    }
  }
  assertCanProceed()
  const ignoredKeys = options.ignoredKeysOverride ?? host.getIgnoredKeys()
  const baseCategories = options.categoriesOverride ?? host.getCategories()

  const computePatch = (expectedBefore?: SettingsSyncPayload) => {
    const currentSettings = host.store.getSettings()
    const currentUi = host.store.getUI()
    const kbRead = readSyncableKeybindings(host.keybindings)
    const effectiveCategories: SettingsSyncCategories = kbRead.ok
      ? { ...baseCategories }
      : { ...baseCategories, keybindings: false }
    const patch = buildLocalPatchFromPayload({
      remotePayload,
      currentSettings,
      currentUi,
      currentKeybindings: kbRead.ok ? kbRead.payload : undefined,
      categories: effectiveCategories,
      ignoredKeys: ignoredKeys.length ? new Set(ignoredKeys) : undefined,
      replaceAll: options.replaceAll === true
    })
    if (!expectedBefore) {
      const concurrentSkippedKeys: string[] = []
      return {
        currentSettings,
        effectiveCategories,
        settingsPatch: patch.settingsPatch,
        uiPatch: patch.uiPatch,
        keybindingsPatch: patch.keybindingsPatch,
        appliedKeys: patch.appliedKeys,
        skippedKeys: patch.skippedKeys,
        concurrentSkippedKeys,
        hadConcurrentLocalEdit: false
      }
    }
    const filtered = filterConcurrentEdits({
      patch,
      currentSettings,
      currentUi,
      currentKeybindings: kbRead.ok ? kbRead.payload : undefined,
      effectiveCategories,
      ignoredKeys,
      expectedLocalBefore: expectedBefore
    })
    return { currentSettings, effectiveCategories, ...filtered }
  }

  let plan = computePatch(options.expectedLocalBefore)
  if (
    Object.keys(plan.settingsPatch).length === 0 &&
    Object.keys(plan.uiPatch).length === 0 &&
    plan.keybindingsPatch === null
  ) {
    // If a prior pull mutated in-memory state before a disk flush failed, retry flush before advancing baseline.
    if (host.hasPendingDiskFlush?.()) {
      await flushSyncStoreOrThrow(host.store)
      host.setPendingDiskFlush?.(false)
    }
    return {
      appliedKeys: [],
      skippedKeys: plan.skippedKeys,
      concurrentSkippedKeys: plan.concurrentSkippedKeys,
      postApplyHash: null,
      appliedCategories: plan.effectiveCategories,
      hadConcurrentLocalEdit: plan.hadConcurrentLocalEdit
    }
  }

  // Fail closed: save durable backup using the exact scope being overwritten before mutating local settings.
  if (options.saveBackup) {
    const genBeforeBackup = host.getLocalChangeGeneration()
    const { payload: prePullLocal, effectiveCategories: backupCategories } =
      extractLocalSyncPayload({
        store: host.store,
        keybindings: host.keybindings,
        categories: baseCategories,
        ignoredKeys
      })
    await host.saveBackupRecord(
      {
        createdAt: Date.now(),
        revision: options.revision ?? 0,
        syncGeneration: options.syncGeneration ?? 0,
        payload: prePullLocal,
        categories: { ...backupCategories },
        ignoredKeys: [...ignoredKeys]
      },
      {
        reason: options.backupReason ?? 'pre-pull',
        pinned: options.pinnedBackup === true,
        changedKeyCount: plan.appliedKeys.length
      }
    )
    assertCanProceed()
    if (host.getLocalChangeGeneration() !== genBeforeBackup) {
      plan = computePatch(options.expectedLocalBefore ?? prePullLocal)
      if (
        Object.keys(plan.settingsPatch).length === 0 &&
        Object.keys(plan.uiPatch).length === 0 &&
        plan.keybindingsPatch === null
      ) {
        return {
          appliedKeys: [],
          skippedKeys: plan.skippedKeys,
          concurrentSkippedKeys: plan.concurrentSkippedKeys,
          postApplyHash: null,
          appliedCategories: plan.effectiveCategories,
          hadConcurrentLocalEdit: true
        }
      }
    }
  }

  const before = plan.currentSettings
  let after = before
  let keybindingSnapshot: KeybindingFileSnapshot | null = null
  let finalAppliedCategories = plan.effectiveCategories
  let finalAppliedKeys = plan.appliedKeys
  const finalSkippedKeys = [...plan.skippedKeys]
  const finalConcurrentSkippedKeys = [...plan.concurrentSkippedKeys]
  let kbConcurrentEdit = false

  // Suppress store notifications ONLY during synchronous store mutations so any user store edit
  // occurring during async keybinding I/O or disk flush still bumps localChangeGeneration.
  const genBeforeAsyncApply = host.getLocalChangeGeneration()
  host.setApplyingRemote(true)
  try {
    if (Object.keys(plan.settingsPatch).length > 0) {
      after = host.store.updateSettings(plan.settingsPatch, { notifyListeners: true })
      host.setPendingDiskFlush?.(true)
    }
    if (Object.keys(plan.uiPatch).length > 0) {
      host.store.updateUI(plan.uiPatch)
      host.refreshUiFingerprint()
      host.setPendingDiskFlush?.(true)
    }
  } finally {
    host.setApplyingRemote(false)
  }

  if (plan.keybindingsPatch) {
    const kbWrite = await writeSyncedKeybindings(host.keybindings, plan.keybindingsPatch, {
      assertCanPublish: assertCanProceed,
      onReloading: (reloading) => host.setApplyingKeybindings?.(reloading)
    })
    keybindingSnapshot = kbWrite.snapshot
    if (kbWrite.concurrentEdit) {
      kbConcurrentEdit = true
      finalAppliedKeys = finalAppliedKeys.filter((key) => key !== 'keybindings')
      finalSkippedKeys.push('keybindings')
      finalConcurrentSkippedKeys.push('keybindings')
    } else if (keybindingSnapshot === null) {
      finalAppliedCategories = { ...plan.effectiveCategories, keybindings: false }
      finalAppliedKeys = finalAppliedKeys.filter((key) => key !== 'keybindings')
      finalSkippedKeys.push('keybindings')
    }
  }

  // Ensure settings/UI disk persistence is durable before baseline advances; retain pending flag on failure.
  await flushSyncStoreOrThrow(host.store)
  host.setPendingDiskFlush?.(false)

  // Detect any local edits made while awaiting keybindings write or disk flush.
  const hadConcurrentLocalEdit =
    plan.hadConcurrentLocalEdit ||
    kbConcurrentEdit ||
    host.getLocalChangeGeneration() !== genBeforeAsyncApply

  const postApplyHash = payloadSha256(
    extractLocalSyncPayload({
      store: host.store,
      keybindings: host.keybindings,
      categories: host.getCategories(),
      ignoredKeys
    }).payload
  )

  if (host.applySideEffects && !host.sessionHost.isDisposed()) {
    await host.applySideEffects({
      patch: plan.settingsPatch,
      before,
      after,
      keybindingSnapshot
    })
  }
  return {
    appliedKeys: finalAppliedKeys,
    skippedKeys: finalSkippedKeys,
    concurrentSkippedKeys: finalConcurrentSkippedKeys,
    postApplyHash,
    appliedCategories: finalAppliedCategories,
    hadConcurrentLocalEdit
  }
}
