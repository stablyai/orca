import type {
  SettingsSyncCategories,
  SettingsSyncPayload,
  SettingsSyncSnapshot
} from '../../shared/settings-sync/settings-sync-types'
import {
  filterPayloadByCategories,
  threeWayMergePayloads
} from '../../shared/settings-sync/settings-sync-merge'
import {
  fetchSyncedSettings,
  uploadSyncedSettings,
  type UploadSyncedSettingsResult
} from './settings-sync-client'
import type { PersistedSettingsSyncState } from './settings-sync-state-store'
import { currentPlatform, payloadSha256 } from './settings-sync-status-and-errors'
import {
  withFencedSession,
  type ConnectedCloudContext,
  type SettingsSyncSessionHost
} from './settings-sync-session'
import type { ApplyPayloadResult } from './settings-sync-apply'

export const MAX_CONFLICT_RETRIES = 3

export type ReconcileHost = {
  readonly sessionHost: SettingsSyncSessionHost
  readonly fetchImpl?: typeof fetch
  readonly getPersisted: () => PersistedSettingsSyncState
  readonly extractLocal: () => {
    payload: SettingsSyncPayload
    effectiveCategories: SettingsSyncCategories
  }
  readonly applyLocally: (
    ctx: ConnectedCloudContext,
    payload: SettingsSyncPayload,
    options: {
      saveBackup: boolean
      revision?: number
      expectedLocalBefore?: SettingsSyncPayload
    }
  ) => Promise<ApplyPayloadResult>
  readonly commitSuccess: (
    ctx: ConnectedCloudContext,
    snapshot: SettingsSyncSnapshot,
    etag: string | null,
    enabled: boolean,
    precomputedLocalHash: string | null,
    appliedCategories?: SettingsSyncCategories
  ) => Promise<void>
  readonly markSilentNoOpSynced: (args: { silent: boolean; nextLocalHash?: string }) => void
  readonly scheduleLocalPush: () => void
}

export async function uploadPayloadOrConflict(
  host: ReconcileHost,
  ctx: ConnectedCloudContext,
  expectedRevision: number,
  payload: SettingsSyncPayload
): Promise<UploadSyncedSettingsResult> {
  return withFencedSession(host.sessionHost, ctx, (session) =>
    uploadSyncedSettings(
      ctx.cloudConfig,
      session,
      {
        expectedRevision,
        // Never upload local hostnames / machineName to protect privacy.
        machineLabel: null,
        platform: currentPlatform(),
        payload
      },
      { fetchImpl: host.fetchImpl }
    )
  )
}

export async function uploadPayload(
  host: ReconcileHost,
  ctx: ConnectedCloudContext,
  expectedRevision: number,
  payload: SettingsSyncPayload
): Promise<{ snapshot: SettingsSyncSnapshot; etag: string | null; unchanged: boolean }> {
  const res = await uploadPayloadOrConflict(host, ctx, expectedRevision, payload)
  if (res.status !== 'ok') {
    throw new Error('Cloud settings changed concurrently. Please retry.')
  }
  return { snapshot: res.snapshot, etag: res.etag, unchanged: res.unchanged }
}

export async function reconcileWithRemoteSnapshot(
  host: ReconcileHost,
  ctx: ConnectedCloudContext,
  initialRemote: SettingsSyncSnapshot | null,
  initialEtag: string | null
): Promise<{ appliedKeys: string[]; pushed: boolean }> {
  let remote = initialRemote
  let etag = initialEtag
  for (let attempt = 0; attempt <= MAX_CONFLICT_RETRIES; attempt += 1) {
    const { payload: localPayload, effectiveCategories } = host.extractLocal()
    const localHash = payloadSha256(localPayload)

    if (!remote) {
      const upload = await uploadPayloadOrConflict(host, ctx, 0, localPayload)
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
      if (attempt === MAX_CONFLICT_RETRIES) {
        throw new Error('Could not complete Settings Sync due to concurrent changes.')
      }
      remote = upload.snapshot
      etag = upload.etag
      continue
    }

    const merge = threeWayMergePayloads({
      base: host.getPersisted().baseSnapshot,
      local: localPayload,
      remote: remote.payload,
      categories: effectiveCategories,
      conflictPolicy: 'prefer-remote'
    })
    if (!merge.shouldPushToRemote) {
      const applied = merge.shouldApplyToLocal
        ? await host.applyLocally(ctx, merge.merged, {
            saveBackup: true,
            revision: remote.revision
          })
        : {
            appliedKeys: [],
            postApplyHash: localHash,
            appliedCategories: effectiveCategories,
            hadConcurrentLocalEdit: false
          }
      await host.commitSuccess(
        ctx,
        remote,
        etag,
        true,
        applied.postApplyHash,
        applied.appliedCategories
      )
      return { appliedKeys: applied.appliedKeys, pushed: false }
    }
    const upload = await uploadPayloadOrConflict(host, ctx, remote.revision, merge.merged)
    if (upload.status === 'ok') {
      const applied = merge.shouldApplyToLocal
        ? await host.applyLocally(ctx, upload.snapshot.payload, {
            saveBackup: true,
            revision: upload.snapshot.revision,
            expectedLocalBefore: localPayload
          })
        : {
            appliedKeys: [],
            postApplyHash: localHash,
            appliedCategories: effectiveCategories,
            hadConcurrentLocalEdit: false
          }
      const committedHash = applied.hadConcurrentLocalEdit
        ? payloadSha256(
            filterPayloadByCategories(upload.snapshot.payload, applied.appliedCategories, false)
          )
        : applied.postApplyHash
      await host.commitSuccess(
        ctx,
        upload.snapshot,
        upload.etag,
        true,
        committedHash,
        applied.appliedCategories
      )
      if (applied.hadConcurrentLocalEdit) {
        host.scheduleLocalPush()
      }
      return { appliedKeys: applied.appliedKeys, pushed: !upload.unchanged }
    }
    if (attempt === MAX_CONFLICT_RETRIES) {
      throw new Error('Could not complete Settings Sync due to concurrent changes.')
    }
    remote = upload.snapshot
    etag = upload.etag
  }
  throw new Error('Could not complete Settings Sync.')
}

export async function performSteadyStateSync(
  host: ReconcileHost,
  ctx: ConnectedCloudContext,
  silent: boolean
): Promise<{ appliedKeys: string[]; pushed: boolean }> {
  const persisted = host.getPersisted()
  const fetched = await withFencedSession(host.sessionHost, ctx, (session) =>
    fetchSyncedSettings(ctx.cloudConfig, session, {
      etag: persisted.lastEtag,
      fetchImpl: host.fetchImpl
    })
  )

  const { payload: localPayload, effectiveCategories } = host.extractLocal()
  const localHash = payloadSha256(localPayload)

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
      conflictPolicy: 'prefer-local'
    })
    if (!merged.shouldPushToRemote) {
      host.markSilentNoOpSynced({ silent, nextLocalHash: localHash })
      return { appliedKeys: [], pushed: false }
    }
    const upload = await uploadPayloadOrConflict(
      host,
      ctx,
      persisted.lastSyncedRevision,
      merged.merged
    )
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
    return reconcileWithRemoteSnapshot(host, ctx, upload.snapshot, upload.etag)
  }

  if (!fetched.exists || !fetched.snapshot) {
    const uploaded = await uploadPayload(host, ctx, 0, localPayload)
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

  return reconcileWithRemoteSnapshot(host, ctx, fetched.snapshot, fetched.etag)
}
