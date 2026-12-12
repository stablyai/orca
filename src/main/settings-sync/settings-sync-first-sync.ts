import { getDefaultPersistedState } from '../../shared/orca-profiles/constants'
import { extractPortablePayload } from '../../shared/settings-sync/settings-sync-allowlist'
import type {
  SettingsSyncCategories,
  SettingsSyncConflictChoice,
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
import { SettingsSyncRequestError } from './settings-sync-client'
import { payloadSha256 } from './settings-sync-status-and-errors'
import type { ConnectedCloudContext } from './settings-sync-session'
import { uploadPayloadOrConflict, type ReconcileHost } from './settings-sync-reconcile'

const ALL_CATEGORIES_ENABLED: SettingsSyncCategories = {
  appearance: true,
  terminal: true,
  editor: true,
  agents: true,
  workflows: true,
  keybindings: true
}

export function isLocalProfilePristine(
  localPayload: SettingsSyncPayload,
  categories: SettingsSyncCategories,
  ignoredKeys: readonly string[]
): boolean {
  const defaults = getDefaultPersistedState('')
  const defaultPayload = extractPortablePayload({
    settings: defaults.settings,
    ui: defaults.ui,
    keybindings: undefined,
    categories,
    ignoredKeys: ignoredKeys.length ? new Set(ignoredKeys) : undefined
  })
  return canonicalizeSyncPayload(localPayload) === canonicalizeSyncPayload(defaultPayload)
}

export async function applyFirstSyncStrategy(
  host: ReconcileHost,
  ctx: ConnectedCloudContext,
  initialRemote: SettingsSyncSnapshot,
  initialEtag: string | null,
  strategy: SettingsSyncStrategy,
  resolutions?: Readonly<Record<string, SettingsSyncConflictChoice>>
): Promise<{ appliedKeys: string[]; pushed: boolean }> {
  const remote = initialRemote
  const etag = initialEtag
  const persisted = host.getPersisted()
  const {
    payload: localPayload,
    effectiveCategories,
    unsyncableKeybindingPaths
  } = host.extractLocal()
  const combinedIgnored = [...persisted.ignoredKeys, ...unsyncableKeybindingPaths]
  const ignoredSet = combinedIgnored.length ? new Set(combinedIgnored) : undefined
  const localHash = payloadSha256(localPayload)

  let targetMerged: SettingsSyncPayload
  let shouldApply = false
  let shouldPush = false
  let replaceAll = false

  if (strategy === 'use-cloud') {
    targetMerged = remote.payload
    replaceAll = true
    shouldApply =
      diffSyncPayloads({
        local: localPayload,
        remote: remote.payload,
        categories: effectiveCategories,
        ignoredKeys: ignoredSet,
        remoteUpdatedAt: remote.updatedAt,
        remoteUpdatedBy: remote.updatedBy
      }).totalDifferences > 0
    shouldPush = false
  } else if (strategy === 'use-local') {
    targetMerged = buildUseLocalPayload({
      local: localPayload,
      remote: remote.payload,
      categories: effectiveCategories,
      ignoredKeys: ignoredSet
    })
    shouldApply = false
    shouldPush =
      canonicalizeSyncPayload(targetMerged) !==
      canonicalizeSyncPayload(
        filterPayloadByCategories(remote.payload, ALL_CATEGORIES_ENABLED, false)
      )
  } else {
    const merged = threeWayMergePayloads({
      base: persisted.baseSnapshot,
      local: localPayload,
      remote: remote.payload,
      categories: effectiveCategories,
      conflictPolicy: strategy === 'merge-prefer-local' ? 'prefer-local' : 'prefer-remote',
      ignoredKeys: ignoredSet,
      resolutions
    })
    // Never write merge-introduced cross-action keybinding collisions (even if incompatible explicit choices were picked).
    const hasRemainingKbCollision = merged.conflicts.some((c) => c.path.section === 'keybindings')
    if (hasRemainingKbCollision) {
      throw new SettingsSyncRequestError(409, 'revision_conflict')
    }
    targetMerged = merged.merged
    shouldApply = merged.shouldApplyToLocal
    shouldPush = merged.shouldPushToRemote
  }

  if (!shouldPush) {
    const applied = shouldApply
      ? await host.applyLocally(ctx, targetMerged, {
          saveBackup: true,
          revision: remote.revision,
          syncGeneration: remote.syncGeneration,
          expectedLocalBefore: localPayload,
          replaceAll
        })
      : {
          appliedKeys: [],
          skippedKeys: [],
          postApplyHash: localHash,
          appliedCategories: effectiveCategories,
          hadConcurrentLocalEdit: false
        }
    const committedHash = applied.hadConcurrentLocalEdit
      ? payloadSha256(filterPayloadByCategories(remote.payload, applied.appliedCategories, false))
      : applied.postApplyHash
    await host.commitSuccess(
      ctx,
      remote,
      applied.hadConcurrentLocalEdit ? null : etag,
      true,
      committedHash,
      applied.appliedCategories,
      applied.skippedKeys
    )
    if (applied.hadConcurrentLocalEdit) {
      host.scheduleLocalPush()
    }
    return { appliedKeys: applied.appliedKeys, pushed: false }
  }

  const upload = await uploadPayloadOrConflict(host, ctx, {
    expectedRevision: remote.revision,
    expectedSyncGeneration: remote.syncGeneration,
    payload: targetMerged
  })
  if (upload.status === 'cleared') {
    throw new SettingsSyncRequestError(409, 'cloud_cleared')
  }
  if (upload.status === 'corrupt') {
    throw new SettingsSyncRequestError(409, 'cloud_corrupt')
  }
  if (upload.status === 'ok') {
    const applied = shouldApply
      ? await host.applyLocally(ctx, upload.snapshot.payload, {
          saveBackup: true,
          revision: upload.snapshot.revision,
          syncGeneration: upload.snapshot.syncGeneration,
          expectedLocalBefore: localPayload,
          replaceAll
        })
      : {
          appliedKeys: [],
          skippedKeys: [],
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
      applied.hadConcurrentLocalEdit ? null : upload.etag,
      true,
      committedHash,
      applied.appliedCategories,
      applied.skippedKeys
    )
    if (applied.hadConcurrentLocalEdit) {
      host.scheduleLocalPush()
    }
    return { appliedKeys: applied.appliedKeys, pushed: !upload.unchanged }
  }
  // Never silently replay a reviewed first-sync decision against a newer unreviewed cloud revision.
  throw new SettingsSyncRequestError(409, 'revision_conflict')
}
