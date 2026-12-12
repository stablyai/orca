import { saveSettingsSyncBackup } from './settings-sync-backups'
import { applyPayloadLocally, type ApplyPayloadHost } from './settings-sync-apply'
import type { ReconcileHost } from './settings-sync-reconcile'
import type { SettingsSyncActionContext } from './settings-sync-actions'
import type { SettingsSyncScheduler } from './settings-sync-scheduler'
import type { SettingsSyncStateController } from './settings-sync-controller'
import type { SettingsSyncServiceOptions } from './settings-sync-service'

export function buildSettingsSyncActionContext(args: {
  options: SettingsSyncServiceOptions
  state: SettingsSyncStateController
  scheduler: SettingsSyncScheduler
}): SettingsSyncActionContext {
  const { options, state, scheduler } = args

  const saveBackupRecord: ApplyPayloadHost['saveBackupRecord'] = async (backup, meta) => {
    const profileId = state.profileId
    const userId = state.persisted.userId
    if (profileId && userId) {
      await saveSettingsSyncBackup(options.userDataPath, profileId, {
        userId,
        createdAt: backup.createdAt,
        revision: backup.revision,
        syncGeneration: backup.syncGeneration ?? state.persisted.lastSyncGeneration,
        reason: meta.reason,
        pinned: meta.pinned,
        changedKeyCount: meta.changedKeyCount,
        categories: backup.categories ?? { ...state.persisted.categories },
        ...(backup.ignoredKeys ? { ignoredKeys: [...backup.ignoredKeys] } : {}),
        payload: backup.payload
      })
      await state.refreshBackupCount()
    }
    if (meta.reason !== 'pre-conflict') {
      state.persisted = { ...state.persisted, lastBackupBeforePull: backup }
      await state.savePersistedState()
    }
  }

  const applyHost: ApplyPayloadHost = {
    store: options.store,
    keybindings: options.keybindings,
    sessionHost: state.sessionHost,
    getCategories: () => state.persisted.categories,
    getIgnoredKeys: () => state.persisted.ignoredKeys,
    getLocalChangeGeneration: () => scheduler.getLocalChangeGeneration(),
    hasPendingDiskFlush: () => state.pendingDiskFlush,
    setPendingDiskFlush: (pending) => {
      state.pendingDiskFlush = pending
    },
    saveBackupRecord,
    setApplyingRemote: (applying) => {
      state.isApplyingRemote = applying
    },
    setApplyingKeybindings: (applying) => {
      state.isApplyingKeybindings = applying
    },
    refreshUiFingerprint: () => scheduler.refreshUiFingerprint(),
    applySideEffects: options.applySideEffects
  }

  const reconcileHost: ReconcileHost = {
    sessionHost: state.sessionHost,
    fetchImpl: options.fetchImpl,
    getPersisted: () => state.persisted,
    extractLocal: () => state.extractLocalPayload(),
    saveBackupRecord,
    applyLocally: (ctx, payload, applyOptions) =>
      applyPayloadLocally(applyHost, ctx, payload, applyOptions),
    commitSuccess: (
      ctx,
      snapshot,
      etag,
      enabled,
      precomputedLocalHash,
      appliedCategories,
      skipped
    ) =>
      state.commitSyncSuccess(
        ctx,
        snapshot,
        etag,
        enabled,
        precomputedLocalHash,
        appliedCategories,
        skipped
      ),
    recordPendingConflicts: (ctx, conflicts) => state.recordPendingConflicts(ctx, conflicts),
    handleCloudClearedRemotely: (ctx, gen, rev) => state.handleCloudClearedRemotely(ctx, gen, rev),
    markSilentNoOpSynced: ({ silent, nextLocalHash }) => {
      const hadError = state.errorMessage !== null || state.runtimeState === 'offline'
      state.persisted = {
        ...state.persisted,
        lastSyncedAt: Date.now(),
        ...(nextLocalHash !== undefined ? { lastSyncedHash: nextLocalHash } : {})
      }
      state.runtimeState = 'synced'
      state.errorMessage = null
      state.errorCode = null
      if (!silent || hadError) {
        state.emitStatus()
      }
    },
    scheduleLocalPush: () => scheduler.scheduleLocalPush()
  }

  return {
    sessionHost: state.sessionHost,
    applyHost,
    reconcileHost,
    fetchImpl: options.fetchImpl,
    getProfileId: () => state.profileId,
    userDataPath: options.userDataPath,
    ensureLoaded: () => state.ensureLoaded(),
    getPersisted: () => state.persisted,
    setPersisted: (next) => {
      state.persisted = next
    },
    savePersistedState: () => state.savePersistedState(),
    refreshBackupCount: () => state.refreshBackupCount(),
    getStatus: () => state.getStatus(),
    isConnected: () => state.isConnected(),
    setSyncing: () => state.setSyncing(),
    getPendingFirstSyncChoice: () => state.pendingFirstSyncChoice,
    setPendingFirstSyncChoice: (choice) => {
      state.pendingFirstSyncChoice = choice
    },
    setCloudProbe: (probe) => {
      state.cloudProbe = probe
    },
    getPendingDeleteRetryTarget: () => state.pendingDeleteRetryTarget,
    setPendingDeleteRetryTarget: (target) => {
      state.pendingDeleteRetryTarget = target
    },
    resetTransientState: (nextState) => state.resetTransientState(nextState),
    clearTimers: () => scheduler.clearTimers(),
    refreshTimers: () => scheduler.refreshTimers(),
    emitStatus: () => state.emitStatus(),
    commitSyncSuccess: (
      ctx,
      snapshot,
      etag,
      enabled,
      precomputedLocalHash,
      appliedCategories,
      skipped
    ) =>
      state.commitSyncSuccess(
        ctx,
        snapshot,
        etag,
        enabled,
        precomputedLocalHash,
        appliedCategories,
        skipped
      ),
    handleOperationError: (error) => state.handleOperationError(error)
  }
}
