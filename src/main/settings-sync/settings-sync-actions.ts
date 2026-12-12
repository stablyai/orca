import {
  SETTINGS_SYNC_CATEGORIES,
  type SettingsSyncActionResult,
  type SettingsSyncCategories,
  type SettingsSyncPendingChoice,
  type SettingsSyncSnapshot,
  type SettingsSyncState,
  type SettingsSyncStatus,
  type SettingsSyncStrategy
} from '../../shared/settings-sync/settings-sync-types'
import {
  diffSyncPayloads,
  filterPayloadByCategories
} from '../../shared/settings-sync/settings-sync-merge'
import { deleteSyncedSettingsRemote, fetchSyncedSettings } from './settings-sync-client'
import {
  createDefaultPersistedSyncState,
  type PersistedSettingsSyncState
} from './settings-sync-state-store'
import { hasAnyEnabledCategory, payloadSha256 } from './settings-sync-status-and-errors'
import {
  assertSameAccount,
  requireConnectedCloudContext,
  withFencedSession,
  type ConnectedCloudContext,
  type SettingsSyncSessionHost
} from './settings-sync-session'
import { applyPayloadLocally, type ApplyPayloadHost } from './settings-sync-apply'
import { applyFirstSyncStrategy } from './settings-sync-first-sync'
import {
  performSteadyStateSync,
  uploadPayload,
  type ReconcileHost
} from './settings-sync-reconcile'

export type SettingsSyncActionContext = {
  readonly sessionHost: SettingsSyncSessionHost
  readonly applyHost: ApplyPayloadHost
  readonly reconcileHost: ReconcileHost
  readonly fetchImpl?: typeof fetch
  readonly ensureLoaded: () => Promise<void>
  readonly getPersisted: () => PersistedSettingsSyncState
  readonly setPersisted: (next: PersistedSettingsSyncState) => void
  readonly savePersistedState: () => Promise<void>
  readonly getStatus: () => SettingsSyncStatus
  readonly isConnected: () => boolean
  readonly setSyncing: () => void
  readonly setPendingFirstSyncChoice: (choice: SettingsSyncPendingChoice | null) => void
  readonly resetTransientState: (state: SettingsSyncState) => void
  readonly clearTimers: () => void
  readonly refreshTimers: () => void
  readonly emitStatus: () => void
  readonly commitSyncSuccess: (
    ctx: ConnectedCloudContext,
    snapshot: SettingsSyncSnapshot,
    etag: string | null,
    enabled: boolean,
    precomputedLocalHash: string | null,
    appliedCategories?: SettingsSyncCategories
  ) => Promise<void>
  readonly handleOperationError: (error: unknown) => SettingsSyncActionResult
}

export async function runEnableSync(
  ctrl: SettingsSyncActionContext,
  strategy?: SettingsSyncStrategy
): Promise<SettingsSyncActionResult> {
  await ctrl.ensureLoaded()
  const ctx = requireConnectedCloudContext(ctrl.sessionHost)
  if (!ctx.ok) {
    return { ok: false, status: ctrl.getStatus(), error: ctx.error }
  }
  if (!hasAnyEnabledCategory(ctrl.getPersisted().categories)) {
    return {
      ok: false,
      status: ctrl.getStatus(),
      error: 'Enable at least one category before turning on Settings Sync.'
    }
  }
  ctrl.setSyncing()
  try {
    const remote = await withFencedSession(ctrl.sessionHost, ctx, (session) =>
      fetchSyncedSettings(ctx.cloudConfig, session, { fetchImpl: ctrl.fetchImpl })
    )
    if (remote.status === 'not-modified') {
      throw new Error('Unexpected 304 on initial settings fetch')
    }
    const { payload: localPayload, effectiveCategories } = ctrl.reconcileHost.extractLocal()
    const localHash = payloadSha256(localPayload)

    if (!remote.exists || !remote.snapshot) {
      const uploaded = await uploadPayload(ctrl.reconcileHost, ctx, 0, localPayload)
      await ctrl.commitSyncSuccess(
        ctx,
        uploaded.snapshot,
        uploaded.etag,
        true,
        localHash,
        effectiveCategories
      )
      ctrl.setPendingFirstSyncChoice(null)
      ctrl.refreshTimers()
      return { ok: true, pushed: true, status: ctrl.getStatus() }
    }

    const diff = diffSyncPayloads({
      local: localPayload,
      remote: remote.snapshot.payload,
      categories: effectiveCategories,
      remoteUpdatedAt: remote.snapshot.updatedAt,
      remoteUpdatedBy: remote.snapshot.updatedBy
    })
    if (diff.totalDifferences > 0 && !strategy) {
      ctrl.resetTransientState('idle')
      ctrl.setPendingFirstSyncChoice({ remoteRevision: remote.snapshot.revision, diff })
      ctrl.emitStatus()
      return { ok: true, needsFirstSyncChoice: true, status: ctrl.getStatus() }
    }

    const result = await applyFirstSyncStrategy(
      ctrl.reconcileHost,
      ctx,
      remote.snapshot,
      remote.etag,
      strategy ?? 'merge-prefer-cloud'
    )
    ctrl.setPendingFirstSyncChoice(null)
    ctrl.refreshTimers()
    return {
      ok: true,
      appliedKeys: result.appliedKeys,
      pushed: result.pushed,
      status: ctrl.getStatus()
    }
  } catch (error) {
    return ctrl.handleOperationError(error)
  }
}

export async function runSetCategories(
  ctrl: SettingsSyncActionContext,
  patch: Partial<SettingsSyncCategories>
): Promise<{ result: SettingsSyncActionResult; shouldTriggerSync: boolean }> {
  await ctrl.ensureLoaded()
  const persisted = ctrl.getPersisted()
  const prev = persisted.categories
  const next: SettingsSyncCategories = { ...prev }
  let newlyEnabled = false
  let changed = false
  for (const cat of SETTINGS_SYNC_CATEGORIES) {
    if (typeof patch[cat] === 'boolean' && patch[cat] !== prev[cat]) {
      next[cat] = patch[cat]
      changed = true
      if (patch[cat]) {
        newlyEnabled = true
      }
    }
  }
  if (!changed) {
    return { result: { ok: true, status: ctrl.getStatus() }, shouldTriggerSync: false }
  }
  const nextBase = persisted.baseSnapshot
    ? filterPayloadByCategories(persisted.baseSnapshot, next, false)
    : null
  ctrl.setPersisted({
    ...persisted,
    categories: next,
    baseSnapshot: nextBase,
    lastEtag: null,
    ...(!newlyEnabled && persisted.enabled
      ? { lastSyncedHash: nextBase ? payloadSha256(nextBase) : null }
      : {})
  })
  await ctrl.savePersistedState()
  ctrl.refreshTimers()
  ctrl.emitStatus()
  return {
    result: { ok: true, status: ctrl.getStatus() },
    shouldTriggerSync: newlyEnabled && persisted.enabled && ctrl.isConnected()
  }
}

export async function runSyncNow(
  ctrl: SettingsSyncActionContext,
  silent: boolean
): Promise<SettingsSyncActionResult> {
  await ctrl.ensureLoaded()
  const ctx = requireConnectedCloudContext(ctrl.sessionHost)
  if (!ctx.ok) {
    return { ok: false, status: ctrl.getStatus(), error: ctx.error }
  }
  const persisted = ctrl.getPersisted()
  if (!persisted.enabled) {
    return { ok: false, status: ctrl.getStatus(), error: 'Settings Sync is turned off.' }
  }
  if (!hasAnyEnabledCategory(persisted.categories)) {
    return { ok: false, status: ctrl.getStatus(), error: 'All sync categories are turned off.' }
  }
  if (!silent) {
    ctrl.setSyncing()
  }
  try {
    const result = await performSteadyStateSync(ctrl.reconcileHost, ctx, silent)
    return {
      ok: true,
      appliedKeys: result.appliedKeys,
      pushed: result.pushed,
      status: ctrl.getStatus()
    }
  } catch (error) {
    return ctrl.handleOperationError(error)
  }
}

export async function runUndoLastSync(
  ctrl: SettingsSyncActionContext
): Promise<SettingsSyncActionResult> {
  await ctrl.ensureLoaded()
  const ctx = requireConnectedCloudContext(ctrl.sessionHost)
  if (!ctx.ok) {
    return { ok: false, status: ctrl.getStatus(), error: ctx.error }
  }
  const persisted = ctrl.getPersisted()
  const backup = persisted.lastBackupBeforePull
  if (!backup || persisted.userId !== ctx.userId) {
    return {
      ok: false,
      status: ctrl.getStatus(),
      error: 'No previous settings backup is available to restore.'
    }
  }
  try {
    const { appliedKeys } = await applyPayloadLocally(ctrl.applyHost, ctx, backup.payload, {
      saveBackup: false,
      categoriesOverride: backup.categories
    })
    ctrl.clearTimers()
    ctrl.setPersisted({ ...ctrl.getPersisted(), enabled: false, lastBackupBeforePull: null })
    await ctrl.savePersistedState()
    ctrl.resetTransientState('disabled')
    ctrl.emitStatus()
    return { ok: true, appliedKeys, status: ctrl.getStatus() }
  } catch (error) {
    return ctrl.handleOperationError(error)
  }
}

export async function runClearCloud(
  ctrl: SettingsSyncActionContext
): Promise<SettingsSyncActionResult> {
  await ctrl.ensureLoaded()
  const ctx = requireConnectedCloudContext(ctrl.sessionHost)
  if (!ctx.ok) {
    return { ok: false, status: ctrl.getStatus(), error: ctx.error }
  }
  ctrl.setSyncing()
  try {
    const res = await withFencedSession(ctrl.sessionHost, ctx, (session) =>
      deleteSyncedSettingsRemote(ctx.cloudConfig, session, { fetchImpl: ctrl.fetchImpl })
    )
    if (res.status !== 'ok') {
      throw new Error('Could not clear cloud settings due to a concurrent update.')
    }
    assertSameAccount(ctrl.sessionHost, ctx)
    ctrl.clearTimers()
    ctrl.setPersisted({
      ...createDefaultPersistedSyncState(ctx.userId),
      categories: { ...ctrl.getPersisted().categories }
    })
    await ctrl.savePersistedState()
    ctrl.resetTransientState('disabled')
    ctrl.emitStatus()
    return { ok: true, status: ctrl.getStatus() }
  } catch (error) {
    return ctrl.handleOperationError(error)
  }
}
