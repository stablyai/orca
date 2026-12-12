import type {
  SettingsSyncActionResult,
  SettingsSyncBackupSummary,
  SettingsSyncCategories,
  SettingsSyncHistoryEntry,
  SettingsSyncInspectResult,
  SettingsSyncPayload
} from '../../shared/settings-sync/settings-sync-types'
import {
  buildUseLocalPayload,
  estimatePayloadBreakdown,
  filterPayloadByCategories
} from '../../shared/settings-sync/settings-sync-merge'
import {
  fetchSyncedSettings,
  fetchSyncedSettingsHistory,
  fetchSyncedSettingsRevision
} from './settings-sync-client'
import { MAX_CLIENT_UPLOAD_BYTES } from './settings-sync-client-http'
import { listSettingsSyncBackups, readSettingsSyncBackup } from './settings-sync-backups'
import { applyPayloadLocally } from './settings-sync-apply'
import { requireConnectedCloudContext, withFencedSession } from './settings-sync-session'
import { uploadPayload } from './settings-sync-reconcile'
import { payloadSha256 } from './settings-sync-status-and-errors'
import type { SettingsSyncActionContext } from './settings-sync-actions'

function intersectCategories(
  a: SettingsSyncCategories,
  b: SettingsSyncCategories
): SettingsSyncCategories {
  return {
    appearance: a.appearance && b.appearance,
    terminal: a.terminal && b.terminal,
    editor: a.editor && b.editor,
    agents: a.agents && b.agents,
    workflows: a.workflows && b.workflows,
    keybindings: a.keybindings && b.keybindings
  }
}

async function applyRestoredPayload(
  ctrl: SettingsSyncActionContext,
  payload: SettingsSyncPayload,
  categoriesOverride: SettingsSyncCategories | undefined,
  mode: 'pause' | 'push',
  options: {
    backupIgnoredKeys?: readonly string[]
    expectedSyncGeneration?: number
  } = {}
): Promise<SettingsSyncActionResult> {
  const ctx = mode === 'push' ? requireConnectedCloudContext(ctrl.sessionHost) : null
  if (ctx && !ctx.ok) {
    return { ok: false, status: ctrl.getStatus(), error: ctx.error }
  }
  const connectedCtx = ctx && ctx.ok ? ctx : null
  ctrl.setSyncing()
  try {
    const persisted = ctrl.getPersisted()
    const effectiveScope = categoriesOverride ?? persisted.categories
    // Intersect with currently enabled categories for outbound cloud writes so disabled categories are never pushed.
    const pushScope = intersectCategories(effectiveScope, persisted.categories)
    // Union backup's captured exclusions + current exclusions so restores never overwrite or wipe excluded keys.
    const effectiveIgnoredKeys = [
      ...new Set([...persisted.ignoredKeys, ...(options.backupIgnoredKeys ?? [])])
    ]

    if (mode === 'push' && connectedCtx) {
      // Capture local state BEFORE network I/O so edits made during GET/PUT are preserved and pushed next.
      const { payload: localBeforeUpload, unsyncableKeybindingPaths } =
        ctrl.reconcileHost.extractLocal()
      const pushIgnoredSet =
        effectiveIgnoredKeys.length + unsyncableKeybindingPaths.length > 0
          ? new Set([...effectiveIgnoredKeys, ...unsyncableKeybindingPaths])
          : undefined
      const head = await withFencedSession(ctrl.sessionHost, connectedCtx, (session) =>
        fetchSyncedSettings(connectedCtx.cloudConfig, session, { fetchImpl: ctrl.fetchImpl })
      )
      if (head.status !== 'ok') {
        throw new Error('Could not read current cloud settings before pushing restore.')
      }
      // Never silently reinitialize a cleared/corrupt head or cross a cloud generation boundary during restore.
      if (head.state === 'cleared' || head.state === 'corrupt') {
        ctrl.resetTransientState('idle')
        ctrl.emitStatus()
        return {
          ok: false,
          status: ctrl.getStatus(),
          error:
            'Cloud settings were cleared or corrupted. Use "Restore & pause" first, then turn Settings Sync back on.'
        }
      }
      if (
        options.expectedSyncGeneration !== undefined &&
        head.syncGeneration !== options.expectedSyncGeneration
      ) {
        ctrl.resetTransientState('idle')
        ctrl.emitStatus()
        return {
          ok: false,
          status: ctrl.getStatus(),
          error:
            'Cloud settings were reset since that revision was saved. Use "Restore & pause" to apply it locally.'
        }
      }

      // Upload conditionally BEFORE mutating local state so a 409 conflict leaves local settings untouched.
      const mergedPushPayload = buildUseLocalPayload({
        local: payload,
        remote: head.snapshot?.payload ?? { settings: {} },
        categories: pushScope,
        ignoredKeys: pushIgnoredSet
      })
      const uploaded = await uploadPayload(ctrl.reconcileHost, connectedCtx, {
        expectedRevision: head.revision,
        expectedSyncGeneration: head.syncGeneration,
        payload: mergedPushPayload
      })
      const applied = await applyPayloadLocally(ctrl.applyHost, connectedCtx, payload, {
        saveBackup: true,
        backupReason: 'pre-restore',
        categoriesOverride: pushScope,
        ignoredKeysOverride: effectiveIgnoredKeys,
        expectedLocalBefore: localBeforeUpload,
        replaceAll: true
      })
      const committedHash = applied.hadConcurrentLocalEdit
        ? payloadSha256(
            filterPayloadByCategories(uploaded.snapshot.payload, applied.appliedCategories, false)
          )
        : (applied.postApplyHash ?? payloadSha256(ctrl.reconcileHost.extractLocal().payload))
      // Advance baseline to the pushed restore snapshot even for concurrently edited keys so the
      // follow-up push sees them as clean local-only edits (never conflicting with or reverting to old baseline).
      const nonConcurrentSkips = applied.hadConcurrentLocalEdit ? [] : applied.skippedKeys
      await ctrl.commitSyncSuccess(
        connectedCtx,
        uploaded.snapshot,
        applied.hadConcurrentLocalEdit ? null : uploaded.etag,
        true,
        committedHash,
        applied.appliedCategories,
        nonConcurrentSkips
      )
      if (applied.hadConcurrentLocalEdit) {
        ctrl.reconcileHost.scheduleLocalPush()
      }
      ctrl.refreshTimers()
      return { ok: true, appliedKeys: applied.appliedKeys, pushed: true, status: ctrl.getStatus() }
    }

    const { appliedKeys } = await applyPayloadLocally(ctrl.applyHost, connectedCtx, payload, {
      saveBackup: true,
      backupReason: 'pre-restore',
      categoriesOverride: effectiveScope,
      ignoredKeysOverride: effectiveIgnoredKeys,
      replaceAll: true
    })
    ctrl.clearTimers()
    ctrl.setPersisted({
      ...ctrl.getPersisted(),
      enabled: false,
      pendingConflicts: null
    })
    await ctrl.savePersistedState()
    await ctrl.refreshBackupCount()
    ctrl.resetTransientState('disabled')
    ctrl.emitStatus()
    return { ok: true, appliedKeys, pushed: false, status: ctrl.getStatus() }
  } catch (error) {
    return ctrl.handleOperationError(error)
  }
}

export async function runUndoLastSync(
  ctrl: SettingsSyncActionContext
): Promise<SettingsSyncActionResult> {
  await ctrl.ensureLoaded()
  const persisted = ctrl.getPersisted()
  const backup = persisted.lastBackupBeforePull
  if (!backup || !persisted.userId) {
    return {
      ok: false,
      status: ctrl.getStatus(),
      error: 'No previous settings backup is available to restore.'
    }
  }
  const res = await applyRestoredPayload(ctrl, backup.payload, backup.categories, 'pause', {
    backupIgnoredKeys: backup.ignoredKeys
  })
  if (res.ok) {
    ctrl.setPersisted({ ...ctrl.getPersisted(), lastBackupBeforePull: null })
    await ctrl.savePersistedState()
    ctrl.emitStatus()
    return { ...res, status: ctrl.getStatus() }
  }
  return res
}

export async function runListBackups(
  ctrl: SettingsSyncActionContext
): Promise<SettingsSyncBackupSummary[]> {
  await ctrl.ensureLoaded()
  const profileId = ctrl.getProfileId()
  const userId = ctrl.getPersisted().userId
  if (!profileId || !userId) {
    return []
  }
  return listSettingsSyncBackups(ctrl.userDataPath, profileId, userId)
}

export async function runRestoreBackup(
  ctrl: SettingsSyncActionContext,
  args: { backupId: string; mode: 'pause' | 'push' }
): Promise<SettingsSyncActionResult> {
  await ctrl.ensureLoaded()
  const profileId = ctrl.getProfileId()
  if (!profileId) {
    return { ok: false, status: ctrl.getStatus(), error: 'No active profile found.' }
  }
  const persistedUserId = ctrl.getPersisted().userId
  let userId = persistedUserId
  if (args.mode === 'push') {
    const ctx = requireConnectedCloudContext(ctrl.sessionHost)
    if (!ctx.ok) {
      return { ok: false, status: ctrl.getStatus(), error: ctx.error }
    }
    userId = ctx.userId
  }
  if (!userId) {
    return { ok: false, status: ctrl.getStatus(), error: 'No backup user context found.' }
  }
  const backup = await readSettingsSyncBackup(ctrl.userDataPath, profileId, args.backupId, userId)
  if (!backup) {
    return { ok: false, status: ctrl.getStatus(), error: 'Backup could not be found.' }
  }
  return applyRestoredPayload(ctrl, backup.payload, backup.categories, args.mode, {
    backupIgnoredKeys: backup.ignoredKeys
  })
}

export async function runListCloudHistory(
  ctrl: SettingsSyncActionContext
): Promise<SettingsSyncHistoryEntry[]> {
  await ctrl.ensureLoaded()
  const ctx = requireConnectedCloudContext(ctrl.sessionHost)
  if (!ctx.ok) {
    return []
  }
  return withFencedSession(ctrl.sessionHost, ctx, (session) =>
    fetchSyncedSettingsHistory(ctx.cloudConfig, session, { fetchImpl: ctrl.fetchImpl })
  )
}

export async function runRestoreCloudRevision(
  ctrl: SettingsSyncActionContext,
  args: { revision: number; mode: 'pause' | 'push' }
): Promise<SettingsSyncActionResult> {
  await ctrl.ensureLoaded()
  const ctx = requireConnectedCloudContext(ctrl.sessionHost)
  if (!ctx.ok) {
    return { ok: false, status: ctrl.getStatus(), error: ctx.error }
  }
  try {
    const snapshot = await withFencedSession(ctrl.sessionHost, ctx, (session) =>
      fetchSyncedSettingsRevision(ctx.cloudConfig, session, args.revision, {
        fetchImpl: ctrl.fetchImpl
      })
    )
    return await applyRestoredPayload(ctrl, snapshot.payload, undefined, args.mode, {
      expectedSyncGeneration: snapshot.syncGeneration
    })
  } catch (error) {
    return ctrl.handleOperationError(error)
  }
}

export async function runProbeCloudOnboarding(ctrl: SettingsSyncActionContext): Promise<void> {
  await ctrl.ensureLoaded()
  if (ctrl.getPersisted().enabled || !ctrl.isConnected()) {
    return
  }
  const ctx = requireConnectedCloudContext(ctrl.sessionHost)
  if (!ctx.ok) {
    return
  }
  try {
    const fetched = await withFencedSession(ctrl.sessionHost, ctx, (session) =>
      fetchSyncedSettings(ctx.cloudConfig, session, { fetchImpl: ctrl.fetchImpl })
    )
    if (fetched.status === 'ok' && fetched.exists && fetched.snapshot) {
      ctrl.setCloudProbe({
        available: true,
        updatedAt: fetched.snapshot.updatedAt,
        updatedBy: fetched.snapshot.updatedBy
      })
      ctrl.emitStatus()
    } else if (fetched.status === 'ok') {
      ctrl.setCloudProbe({ available: false, updatedAt: null, updatedBy: null })
      ctrl.emitStatus()
    }
  } catch {
    // Non-fatal background onboarding probe.
  }
}

export async function runInspectPayload(
  ctrl: SettingsSyncActionContext
): Promise<SettingsSyncInspectResult> {
  await ctrl.ensureLoaded()
  const { payload } = ctrl.reconcileHost.extractLocal()
  const breakdown = estimatePayloadBreakdown(payload)
  return {
    byteSize: breakdown.byteSize,
    maxBytes: MAX_CLIENT_UPLOAD_BYTES,
    keyCount: breakdown.keyCount,
    byCategoryBytes: breakdown.byCategoryBytes,
    payload
  }
}
