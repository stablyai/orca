import type {
  SettingsSyncCategories,
  SettingsSyncPayload,
  SettingsSyncSnapshot,
  SettingsSyncStrategy
} from '../../shared/settings-sync/settings-sync-types'
import {
  buildUseLocalPayload,
  canonicalizeSyncPayload,
  diffSyncPayloads,
  filterPayloadByCategories,
  threeWayMergePayloads
} from '../../shared/settings-sync/settings-sync-merge'
import { payloadSha256 } from './settings-sync-status-and-errors'
import type { ConnectedCloudContext } from './settings-sync-session'
import {
  MAX_CONFLICT_RETRIES,
  uploadPayloadOrConflict,
  type ReconcileHost
} from './settings-sync-reconcile'

const ALL_CATEGORIES_ENABLED: SettingsSyncCategories = {
  appearance: true,
  terminal: true,
  editor: true,
  agents: true,
  workflows: true,
  keybindings: true
}

export async function applyFirstSyncStrategy(
  host: ReconcileHost,
  ctx: ConnectedCloudContext,
  initialRemote: SettingsSyncSnapshot,
  initialEtag: string | null,
  strategy: SettingsSyncStrategy
): Promise<{ appliedKeys: string[]; pushed: boolean }> {
  let remote: SettingsSyncSnapshot | null = initialRemote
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
      remote = upload.snapshot
      etag = upload.etag
      continue
    }

    let targetMerged: SettingsSyncPayload
    let shouldApply = false
    let shouldPush = false

    if (strategy === 'use-cloud') {
      targetMerged = remote.payload
      shouldApply =
        diffSyncPayloads({
          local: localPayload,
          remote: remote.payload,
          categories: effectiveCategories,
          remoteUpdatedAt: remote.updatedAt,
          remoteUpdatedBy: remote.updatedBy
        }).totalDifferences > 0
      shouldPush = false
    } else if (strategy === 'use-local') {
      targetMerged = buildUseLocalPayload({
        local: localPayload,
        remote: remote.payload,
        categories: effectiveCategories
      })
      shouldApply = false
      shouldPush =
        canonicalizeSyncPayload(targetMerged) !==
        canonicalizeSyncPayload(filterPayloadByCategories(remote.payload, ALL_CATEGORIES_ENABLED))
    } else {
      const merged = threeWayMergePayloads({
        base: null,
        local: localPayload,
        remote: remote.payload,
        categories: effectiveCategories,
        conflictPolicy: strategy === 'merge-prefer-local' ? 'prefer-local' : 'prefer-remote'
      })
      targetMerged = merged.merged
      shouldApply = merged.shouldApplyToLocal
      shouldPush = merged.shouldPushToRemote
    }

    if (!shouldPush) {
      const applied = shouldApply
        ? await host.applyLocally(ctx, targetMerged, {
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

    const upload = await uploadPayloadOrConflict(host, ctx, remote.revision, targetMerged)
    if (upload.status === 'ok') {
      const applied = shouldApply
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
