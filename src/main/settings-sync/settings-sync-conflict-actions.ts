import type {
  SettingsSyncActionResult,
  SettingsSyncConflictChoice
} from '../../shared/settings-sync/settings-sync-types'
import { deleteSyncedSettingsRemote, fetchSyncedSettings } from './settings-sync-client'
import { purgeSettingsSyncBackups } from './settings-sync-backups'
import { createDefaultPersistedSyncState } from './settings-sync-state-store'
import { payloadSha256 } from './settings-sync-status-and-errors'
import {
  assertSameAccount,
  requireConnectedCloudContext,
  withFencedSession
} from './settings-sync-session'
import { reconcileWithRemoteSnapshot } from './settings-sync-reconcile'
import type { SettingsSyncActionContext } from './settings-sync-actions'

export async function runResolveConflicts(
  ctrl: SettingsSyncActionContext,
  resolutions: Readonly<Record<string, SettingsSyncConflictChoice>>
): Promise<SettingsSyncActionResult> {
  await ctrl.ensureLoaded()
  const ctx = requireConnectedCloudContext(ctrl.sessionHost)
  if (!ctx.ok) {
    return { ok: false, status: ctrl.getStatus(), error: ctx.error }
  }
  const persisted = ctrl.getPersisted()
  const pending = persisted.pendingConflicts
  if (!pending) {
    return { ok: true, status: ctrl.getStatus() }
  }
  ctrl.setSyncing()
  try {
    const remote = await withFencedSession(ctrl.sessionHost, ctx, (session) =>
      fetchSyncedSettings(ctx.cloudConfig, session, { fetchImpl: ctrl.fetchImpl })
    )
    if (remote.status === 'not-modified' || !remote.exists || !remote.snapshot) {
      await ctrl.reconcileHost.handleCloudClearedRemotely(
        ctx,
        remote.status === 'ok' ? remote.syncGeneration : persisted.lastSyncGeneration,
        remote.status === 'ok' ? remote.revision : persisted.lastSyncedRevision
      )
      return { ok: false, status: ctrl.getStatus(), error: 'Cloud copy was cleared.' }
    }
    const { payload: localPayload } = ctrl.reconcileHost.extractLocal()
    const isStale =
      remote.snapshot.syncGeneration !== pending.remoteSyncGeneration ||
      remote.snapshot.revision !== pending.remoteRevision ||
      payloadSha256(localPayload) !== pending.localFingerprint
    const result = await reconcileWithRemoteSnapshot(
      ctrl.reconcileHost,
      ctx,
      remote.snapshot,
      remote.etag,
      {
        resolutions: isStale ? undefined : resolutions,
        reviewedConflicts: pending.items,
        holdOnConflicts: true
      }
    )
    ctrl.refreshTimers()
    return {
      ok: !result.hasConflicts,
      appliedKeys: result.appliedKeys,
      pushed: result.pushed,
      hasConflicts: result.hasConflicts,
      status: ctrl.getStatus()
    }
  } catch (error) {
    return ctrl.handleOperationError(error)
  }
}

export async function runClearCloud(
  ctrl: SettingsSyncActionContext
): Promise<SettingsSyncActionResult> {
  await ctrl.ensureLoaded()
  // Allow DELETE even when team policy blocks sync so users can erase existing cloud snapshots.
  const ctx = requireConnectedCloudContext(ctrl.sessionHost, { allowWhenPolicyBlocked: true })
  if (!ctx.ok) {
    return { ok: false, status: ctrl.getStatus(), error: ctx.error }
  }
  // Capture policy status BEFORE setSyncing() clears errorCode.
  const prevStatus = ctrl.getStatus()
  const policyBlocked =
    prevStatus.disabledByTeamPolicy ||
    prevStatus.state === 'policy-disabled' ||
    prevStatus.errorCode === 'disabled_by_team_policy'
  ctrl.setSyncing()
  try {
    const current = ctrl.getPersisted()
    const retryTarget = ctrl.getPendingDeleteRetryTarget()
    let expectedSyncGeneration =
      retryTarget?.syncGeneration ??
      (current.lastSyncGeneration > 0 ? current.lastSyncGeneration : undefined)
    let expectedRevision =
      retryTarget?.revision ??
      (current.lastSyncGeneration > 0 ? current.lastSyncedRevision : undefined)
    if (expectedSyncGeneration === undefined && !policyBlocked) {
      const head = await withFencedSession(ctrl.sessionHost, ctx, (session) =>
        fetchSyncedSettings(ctx.cloudConfig, session, { fetchImpl: ctrl.fetchImpl })
      )
      if (head.status === 'ok') {
        expectedSyncGeneration = head.syncGeneration
        expectedRevision = head.revision
      }
    }
    const res = await withFencedSession(
      ctrl.sessionHost,
      ctx,
      (session) =>
        deleteSyncedSettingsRemote(ctx.cloudConfig, session, {
          expectedSyncGeneration,
          expectedRevision,
          fetchImpl: ctrl.fetchImpl
        }),
      { allowWhenPolicyBlocked: true }
    )
    if (res.status !== 'ok') {
      // Store returned metadata separately for DELETE retry without altering lastSyncGeneration for normal sync.
      if (res.status === 'conflict') {
        ctrl.setPendingDeleteRetryTarget({
          syncGeneration: res.syncGeneration,
          revision: res.revision
        })
      }
      throw new Error('Could not clear cloud settings due to a concurrent update. Try again.')
    }
    assertSameAccount(ctrl.sessionHost, ctx, { allowWhenPolicyBlocked: true })
    ctrl.setPendingDeleteRetryTarget(null)
    ctrl.clearTimers()
    const prev = ctrl.getPersisted()
    ctrl.setPersisted({
      ...createDefaultPersistedSyncState(ctx.userId, prev.clientId),
      deviceLabel: prev.deviceLabel,
      categories: { ...prev.categories },
      ignoredKeys: [...prev.ignoredKeys],
      lastSyncGeneration: res.syncGeneration,
      lastSyncedRevision: res.revision
    })
    ctrl.setCloudProbe({ available: false, updatedAt: null, updatedBy: null })
    await ctrl.savePersistedState()
    ctrl.resetTransientState('disabled')
    ctrl.emitStatus()
    return { ok: true, status: ctrl.getStatus() }
  } catch (error) {
    return ctrl.handleOperationError(error)
  }
}

export async function runSignOutReset(ctrl: SettingsSyncActionContext): Promise<void> {
  await ctrl.ensureLoaded()
  const p = ctrl.getPersisted()
  const hadSyncData =
    p.enabled ||
    p.baseSnapshot !== null ||
    p.lastRemoteSnapshot !== null ||
    p.lastBackupBeforePull !== null ||
    p.lastSyncedRevision > 0 ||
    p.pendingConflicts !== null
  const profileId = ctrl.getProfileId()
  if (profileId) {
    await purgeSettingsSyncBackups(ctrl.userDataPath, profileId)
  }
  await ctrl.refreshBackupCount()
  ctrl.setCloudProbe({ available: false, updatedAt: null, updatedBy: null })
  ctrl.setPersisted({
    ...createDefaultPersistedSyncState(null, p.clientId),
    deviceLabel: p.deviceLabel,
    categories: { ...p.categories },
    ignoredKeys: [...p.ignoredKeys]
  })
  ctrl.resetTransientState('idle')
  if (hadSyncData) {
    await ctrl.savePersistedState()
  }
  ctrl.emitStatus()
}
