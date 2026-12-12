import type {
  SettingsSyncConflictChoice,
  SettingsSyncConflictItem,
  SettingsSyncSnapshot
} from '../../shared/settings-sync/settings-sync-types'
import { threeWayMergePayloads } from '../../shared/settings-sync/settings-sync-merge'
import { fetchSyncedSettings, SettingsSyncRequestError } from './settings-sync-client'
import { payloadSha256 } from './settings-sync-status-and-errors'
import { withFencedSession, type ConnectedCloudContext } from './settings-sync-session'
import { applyAndCommitMergedSnapshot, holdPendingConflicts } from './settings-sync-commit'
import {
  collectCompleteConflictSet,
  filterValidResolutionsOnRetry,
  MAX_CONFLICT_RETRIES,
  sleepWithJitter,
  uploadPayload,
  uploadPayloadOrConflict,
  type ReconcileHost
} from './settings-sync-upload'

export { MAX_CONFLICT_RETRIES, uploadPayload, uploadPayloadOrConflict, type ReconcileHost }

export async function reconcileWithRemoteSnapshot(
  host: ReconcileHost,
  ctx: ConnectedCloudContext,
  initialRemote: SettingsSyncSnapshot,
  initialEtag: string | null,
  options: {
    resolutions?: Readonly<Record<string, SettingsSyncConflictChoice>>
    reviewedConflicts?: readonly SettingsSyncConflictItem[]
    holdOnConflicts?: boolean
  } = {}
): Promise<{ appliedKeys: string[]; pushed: boolean; hasConflicts?: boolean }> {
  let remote = initialRemote
  let etag = initialEtag
  const expectedGen = host.getPersisted().lastSyncGeneration
  const reviewedById = new Map((options.reviewedConflicts ?? []).map((item) => [item.id, item]))

  for (let attempt = 0; attempt <= MAX_CONFLICT_RETRIES; attempt += 1) {
    if (expectedGen > 0 && remote.syncGeneration !== expectedGen) {
      await host.handleCloudClearedRemotely(ctx, remote.syncGeneration, remote.revision)
      return { appliedKeys: [], pushed: false }
    }

    const persisted = host.getPersisted()
    const {
      payload: localPayload,
      effectiveCategories,
      unsyncableKeybindingPaths
    } = host.extractLocal()
    const localHash = payloadSha256(localPayload)
    const combinedIgnored = [...persisted.ignoredKeys, ...unsyncableKeybindingPaths]
    const ignoredSet = combinedIgnored.length ? new Set(combinedIgnored) : undefined

    // After a 409 retry, invalidate any reviewed resolution whose (base, local, remote) tuple changed.
    const activeResolutions =
      attempt > 0 && options.resolutions
        ? filterValidResolutionsOnRetry({
            base: persisted.baseSnapshot,
            local: localPayload,
            remote: remote.payload,
            categories: effectiveCategories,
            ignoredKeys: ignoredSet,
            resolutions: options.resolutions,
            reviewedById
          })
        : options.resolutions

    const merge = threeWayMergePayloads({
      base: persisted.baseSnapshot,
      local: localPayload,
      remote: remote.payload,
      categories: effectiveCategories,
      conflictPolicy: 'prefer-remote',
      ignoredKeys: ignoredSet,
      resolutions: activeResolutions
    })

    if (options.holdOnConflicts && merge.conflicts.length > 0) {
      // Never allow incompatible explicit choices that still cause a keybinding collision to bypass conflict hold.
      const unresolved = merge.conflicts.filter(
        (c) => c.isKeybindingCollision || !activeResolutions?.[c.id]
      )
      if (unresolved.length > 0) {
        const fullConflicts = collectCompleteConflictSet({
          base: persisted.baseSnapshot,
          local: localPayload,
          remote: remote.payload,
          categories: effectiveCategories,
          ignoredKeys: ignoredSet,
          activeResolutions,
          currentConflicts: merge.conflicts
        })
        return holdPendingConflicts({
          host,
          ctx,
          localPayload,
          localHash,
          effectiveCategories,
          ignoredKeys: persisted.ignoredKeys,
          remoteSyncGeneration: remote.syncGeneration,
          remoteRevision: remote.revision,
          items: fullConflicts
        })
      }
    }

    if (!merge.shouldPushToRemote) {
      const appliedKeys = await applyAndCommitMergedSnapshot({
        host,
        ctx,
        snapshot: remote,
        applyPayload: merge.merged,
        etag,
        shouldApplyToLocal: merge.shouldApplyToLocal,
        localPayload,
        localHash,
        effectiveCategories
      })
      return { appliedKeys, pushed: false }
    }

    const upload = await uploadPayloadOrConflict(host, ctx, {
      expectedRevision: remote.revision,
      expectedSyncGeneration: remote.syncGeneration,
      payload: merge.merged
    })
    if (upload.status === 'cleared') {
      await host.handleCloudClearedRemotely(ctx, upload.syncGeneration, upload.revision)
      return { appliedKeys: [], pushed: false }
    }
    if (upload.status === 'corrupt') {
      throw new SettingsSyncRequestError(409, 'cloud_corrupt')
    }
    if (upload.status === 'ok') {
      const appliedKeys = await applyAndCommitMergedSnapshot({
        host,
        ctx,
        snapshot: upload.snapshot,
        applyPayload: upload.snapshot.payload,
        etag: upload.etag,
        shouldApplyToLocal: merge.shouldApplyToLocal,
        localPayload,
        localHash,
        effectiveCategories
      })
      return { appliedKeys, pushed: !upload.unchanged }
    }
    if (!upload.snapshot || attempt === MAX_CONFLICT_RETRIES) {
      throw new Error('Could not complete Settings Sync due to concurrent changes.')
    }
    remote = upload.snapshot
    etag = upload.etag
    await sleepWithJitter(attempt)
  }
  throw new Error('Could not complete Settings Sync.')
}

export async function performSteadyStateSync(
  host: ReconcileHost,
  ctx: ConnectedCloudContext,
  silent: boolean
): Promise<{ appliedKeys: string[]; pushed: boolean; hasConflicts?: boolean }> {
  const persisted = host.getPersisted()
  if (persisted.pendingConflicts) {
    return { appliedKeys: [], pushed: false, hasConflicts: true }
  }
  const fetched = await withFencedSession(host.sessionHost, ctx, (session) =>
    fetchSyncedSettings(ctx.cloudConfig, session, {
      etag: persisted.lastEtag,
      fetchImpl: host.fetchImpl
    })
  )

  const {
    payload: localPayload,
    effectiveCategories,
    unsyncableKeybindingPaths
  } = host.extractLocal()
  const localHash = payloadSha256(localPayload)
  const combinedIgnored = [...persisted.ignoredKeys, ...unsyncableKeybindingPaths]
  const ignoredSet = combinedIgnored.length ? new Set(combinedIgnored) : undefined

  if (fetched.status === 'not-modified') {
    if (localHash === persisted.lastSyncedHash) {
      host.markSilentNoOpSynced({ silent })
      return { appliedKeys: [], pushed: false }
    }
    const remoteBaseline = persisted.lastRemoteSnapshot ?? persisted.baseSnapshot
    const merged = threeWayMergePayloads({
      base: persisted.baseSnapshot,
      local: localPayload,
      remote: remoteBaseline ?? { settings: {} },
      categories: effectiveCategories,
      conflictPolicy: 'prefer-local',
      ignoredKeys: ignoredSet
    })
    if (merged.conflicts.length > 0) {
      return holdPendingConflicts({
        host,
        ctx,
        localPayload,
        localHash,
        effectiveCategories,
        ignoredKeys: persisted.ignoredKeys,
        remoteSyncGeneration: persisted.lastSyncGeneration,
        remoteRevision: persisted.lastSyncedRevision,
        items: merged.conflicts
      })
    }
    if (!merged.shouldPushToRemote) {
      if (merged.shouldApplyToLocal && remoteBaseline) {
        const appliedKeys = await applyAndCommitMergedSnapshot({
          host,
          ctx,
          snapshot: {
            schemaVersion: 1,
            syncGeneration: persisted.lastSyncGeneration,
            revision: persisted.lastSyncedRevision,
            contentHash: persisted.lastSyncedHash ?? localHash,
            updatedAt: persisted.lastRemoteUpdatedAt ?? Date.now(),
            updatedBy: persisted.lastRemoteUpdatedBy ?? { machineLabel: null, platform: null },
            payload: remoteBaseline
          },
          applyPayload: merged.merged,
          etag: fetched.etag ?? persisted.lastEtag,
          shouldApplyToLocal: true,
          localPayload,
          localHash,
          effectiveCategories
        })
        return { appliedKeys, pushed: false }
      }
      host.markSilentNoOpSynced({ silent, nextLocalHash: localHash })
      return { appliedKeys: [], pushed: false }
    }
    const upload = await uploadPayloadOrConflict(host, ctx, {
      expectedRevision: persisted.lastSyncedRevision,
      expectedSyncGeneration:
        persisted.lastSyncGeneration > 0 ? persisted.lastSyncGeneration : undefined,
      payload: merged.merged
    })
    if (upload.status === 'cleared') {
      await host.handleCloudClearedRemotely(ctx, upload.syncGeneration, upload.revision)
      return { appliedKeys: [], pushed: false }
    }
    if (upload.status === 'corrupt') {
      throw new SettingsSyncRequestError(409, 'cloud_corrupt')
    }
    if (upload.status === 'ok') {
      await host.commitSuccess(
        ctx,
        upload.snapshot,
        upload.etag,
        true,
        localHash,
        effectiveCategories
      )
      return { appliedKeys: [], pushed: !upload.unchanged }
    }
    if (!upload.snapshot) {
      await host.handleCloudClearedRemotely(ctx, upload.syncGeneration, upload.revision)
      return { appliedKeys: [], pushed: false }
    }
    return reconcileWithRemoteSnapshot(host, ctx, upload.snapshot, upload.etag, {
      holdOnConflicts: true
    })
  }

  if (fetched.state === 'cleared') {
    await host.handleCloudClearedRemotely(ctx, fetched.syncGeneration, fetched.revision)
    return { appliedKeys: [], pushed: false }
  }
  if (fetched.state === 'corrupt') {
    throw new SettingsSyncRequestError(409, 'cloud_corrupt')
  }
  if (!fetched.exists || !fetched.snapshot) {
    if (persisted.lastSyncedRevision > 0 || persisted.lastSyncGeneration > 0) {
      await host.handleCloudClearedRemotely(ctx, fetched.syncGeneration, fetched.revision)
      return { appliedKeys: [], pushed: false }
    }
    const uploaded = await uploadPayload(host, ctx, {
      expectedRevision: 0,
      expectedSyncGeneration: 0,
      payload: localPayload
    })
    await host.commitSuccess(
      ctx,
      uploaded.snapshot,
      uploaded.etag,
      true,
      localHash,
      effectiveCategories
    )
    return { appliedKeys: [], pushed: !uploaded.unchanged }
  }

  return reconcileWithRemoteSnapshot(host, ctx, fetched.snapshot, fetched.etag, {
    holdOnConflicts: true
  })
}
