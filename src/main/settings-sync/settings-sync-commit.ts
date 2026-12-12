import {
  SETTINGS_SYNC_CATEGORIES,
  type SettingsSyncCategories,
  type SettingsSyncConflictItem,
  type SettingsSyncPayload,
  type SettingsSyncSnapshot
} from '../../shared/settings-sync/settings-sync-types'
import { filterPayloadByCategories } from '../../shared/settings-sync/settings-sync-merge'
import {
  createDefaultPersistedSyncState,
  readPersistedSettingsSyncState,
  writePersistedSettingsSyncState,
  type PersistedSettingsSyncState
} from './settings-sync-state-store'
import { purgeSettingsSyncBackups } from './settings-sync-backups'
import { mergeBaselinePreservingSkipped, payloadSha256 } from './settings-sync-status-and-errors'
import type { ConnectedCloudContext } from './settings-sync-session'
import type { ReconcileHost } from './settings-sync-upload'

export async function holdPendingConflicts(args: {
  host: ReconcileHost
  ctx: ConnectedCloudContext
  localPayload: SettingsSyncPayload
  localHash: string
  effectiveCategories: SettingsSyncCategories
  ignoredKeys: readonly string[]
  remoteSyncGeneration: number
  remoteRevision: number
  items: SettingsSyncConflictItem[]
}): Promise<{ appliedKeys: string[]; pushed: boolean; hasConflicts: true }> {
  await args.host.saveBackupRecord(
    {
      createdAt: Date.now(),
      revision: args.remoteRevision,
      syncGeneration: args.remoteSyncGeneration,
      payload: args.localPayload,
      categories: { ...args.effectiveCategories },
      ignoredKeys: [...args.ignoredKeys]
    },
    { reason: 'pre-conflict', pinned: true, changedKeyCount: args.items.length }
  )
  await args.host.recordPendingConflicts(args.ctx, {
    detectedAt: Date.now(),
    remoteSyncGeneration: args.remoteSyncGeneration,
    remoteRevision: args.remoteRevision,
    localFingerprint: args.localHash,
    items: args.items
  })
  return { appliedKeys: [], pushed: false, hasConflicts: true }
}

export async function applyAndCommitMergedSnapshot(args: {
  host: ReconcileHost
  ctx: ConnectedCloudContext
  snapshot: SettingsSyncSnapshot
  applyPayload: SettingsSyncPayload
  etag: string | null
  shouldApplyToLocal: boolean
  localPayload: SettingsSyncPayload
  localHash: string
  effectiveCategories: SettingsSyncCategories
}): Promise<string[]> {
  const applied = args.shouldApplyToLocal
    ? await args.host.applyLocally(args.ctx, args.applyPayload, {
        saveBackup: true,
        revision: args.snapshot.revision,
        syncGeneration: args.snapshot.syncGeneration,
        expectedLocalBefore: args.localPayload
      })
    : {
        appliedKeys: [],
        skippedKeys: [],
        postApplyHash: args.localHash,
        appliedCategories: args.effectiveCategories,
        hadConcurrentLocalEdit: false
      }
  const committedHash = applied.hadConcurrentLocalEdit
    ? payloadSha256(
        filterPayloadByCategories(args.snapshot.payload, applied.appliedCategories, false)
      )
    : applied.postApplyHash
  await args.host.commitSuccess(
    args.ctx,
    args.snapshot,
    applied.hadConcurrentLocalEdit ? null : args.etag,
    true,
    committedHash,
    applied.appliedCategories,
    applied.skippedKeys
  )
  if (applied.hadConcurrentLocalEdit) {
    args.host.scheduleLocalPush()
  }
  return applied.appliedKeys
}

export function buildCommittedPersistedState(args: {
  prev: PersistedSettingsSyncState
  userId: string
  snapshot: SettingsSyncSnapshot
  etag: string | null
  enabled: boolean
  postApplyLocalHash: string
  appliedCategories?: SettingsSyncCategories
  skippedKeys?: readonly string[]
}): PersistedSettingsSyncState {
  const effectiveApplied = args.appliedCategories ?? args.prev.categories
  const skippedAnyCategory = SETTINGS_SYNC_CATEGORIES.some(
    (cat) => args.prev.categories[cat] && !effectiveApplied[cat]
  )
  // Invalidate ETag if any enabled category was skipped (e.g. unreadable keybindings.json) so recovery pulls immediately.
  const committedEtag = skippedAnyCategory ? null : args.etag
  const enabledBaseline = mergeBaselinePreservingSkipped(
    args.prev.baseSnapshot,
    args.snapshot.payload,
    args.prev.categories,
    effectiveApplied,
    args.skippedKeys ?? []
  )
  // Preserve full unfiltered (already prototype-stripped) cloud snapshot so disabled categories
  // and unknown v(N+1) keys survive 304 local pushes untouched.
  return {
    ...args.prev,
    userId: args.userId,
    enabled: args.enabled,
    lastSyncGeneration: args.snapshot.syncGeneration,
    lastSyncedRevision: args.snapshot.revision,
    lastSyncedAt: Date.now(),
    lastSyncedHash: args.postApplyLocalHash,
    lastEtag: committedEtag,
    lastRemoteUpdatedAt: args.snapshot.updatedAt,
    lastRemoteUpdatedBy: args.snapshot.updatedBy,
    clearedRemotelyAt: null,
    rateLimitUntil: 0,
    baseSnapshot: enabledBaseline,
    lastRemoteSnapshot: args.snapshot.payload,
    pendingConflicts: null
  }
}

export function buildClearedRemotelyState(
  prev: PersistedSettingsSyncState,
  syncGeneration: number,
  revision: number
): PersistedSettingsSyncState {
  return {
    ...prev,
    enabled: false,
    lastSyncGeneration: syncGeneration,
    lastSyncedRevision: revision,
    lastEtag: null,
    lastRemoteSnapshot: null,
    pendingConflicts: null,
    clearedRemotelyAt: Date.now()
  }
}

export function isAccountSnapshotStale(
  disposed: boolean,
  currentEpoch: number,
  enqueuedEpoch: number,
  currentAuth: { activeProfileId: string; cloud?: { userId: string } },
  enqueuedAuth: { activeProfileId: string; cloud?: { userId: string } }
): boolean {
  return (
    disposed ||
    currentEpoch !== enqueuedEpoch ||
    currentAuth.activeProfileId !== enqueuedAuth.activeProfileId ||
    (currentAuth.cloud?.userId ?? null) !== (enqueuedAuth.cloud?.userId ?? null)
  )
}

export function hasProfileOrUserDrifted(
  profileId: string | null,
  persistedUserId: string | null,
  auth: { activeProfileId: string; cloud?: { userId: string } }
): boolean {
  const authUserId = auth.cloud?.userId ?? null
  return (
    profileId !== auth.activeProfileId ||
    (authUserId !== null && persistedUserId !== null && authUserId !== persistedUserId)
  )
}

export async function runFencedAccountOperation<T>(args: {
  enqueuedEpoch: number
  enqueuedAuth: { activeProfileId: string; cloud?: { userId: string } }
  isDisposed: () => boolean
  getAccountEpoch: () => number
  getAuthStatus: () => { activeProfileId: string; cloud?: { userId: string } }
  ensureLoaded: () => Promise<void>
  setExpectedEpoch: (epoch: number | null) => void
  fn: () => Promise<T>
  onStale: () => T
}): Promise<T> {
  const stale = (): boolean =>
    isAccountSnapshotStale(
      args.isDisposed(),
      args.getAccountEpoch(),
      args.enqueuedEpoch,
      args.getAuthStatus(),
      args.enqueuedAuth
    )
  if (stale()) {
    return args.onStale()
  }
  await args.ensureLoaded()
  if (stale()) {
    return args.onStale()
  }
  args.setExpectedEpoch(args.enqueuedEpoch)
  try {
    return await args.fn()
  } finally {
    args.setExpectedEpoch(null)
  }
}

export async function loadProfileSyncState(args: {
  userDataPath: string
  nextProfileId: string
  userId: string | null
  loaded: boolean
  currentProfileId: string | null
  currentPersisted: PersistedSettingsSyncState
}): Promise<{ persisted: PersistedSettingsSyncState; switchedUser: boolean }> {
  let persisted =
    !args.loaded || args.currentProfileId !== args.nextProfileId
      ? await readPersistedSettingsSyncState(args.userDataPath, args.nextProfileId)
      : args.currentPersisted
  let switchedUser = false
  if (args.userId && persisted.userId && persisted.userId !== args.userId) {
    await purgeSettingsSyncBackups(args.userDataPath, args.nextProfileId)
    persisted = createDefaultPersistedSyncState(args.userId, persisted.clientId)
    await writePersistedSettingsSyncState(args.userDataPath, args.nextProfileId, persisted)
    switchedUser = true
  } else if (args.userId && persisted.userId === null) {
    persisted = { ...persisted, userId: args.userId }
  }
  return { persisted, switchedUser }
}
