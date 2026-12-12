import type {
  SettingsSyncBackupSummary,
  SettingsSyncCategories,
  SettingsSyncConflictChoice,
  SettingsSyncConflictItem,
  SettingsSyncPayload,
  SettingsSyncPendingConflicts,
  SettingsSyncSnapshot
} from '../../shared/settings-sync/settings-sync-types'
import {
  deepEqualSyncValue,
  threeWayMergePayloads
} from '../../shared/settings-sync/settings-sync-merge'
import {
  SettingsSyncRequestError,
  uploadSyncedSettings,
  type UploadSyncedSettingsResult
} from './settings-sync-client'
import type {
  PersistedSettingsSyncState,
  SettingsSyncBackupRecord
} from './settings-sync-state-store'
import { currentPlatform } from './settings-sync-status-and-errors'
import {
  withFencedSession,
  type ConnectedCloudContext,
  type SettingsSyncSessionHost
} from './settings-sync-session'
import type { ApplyPayloadResult } from './settings-sync-apply'

export function filterValidResolutionsOnRetry(args: {
  base: SettingsSyncPayload | null
  local: SettingsSyncPayload
  remote: SettingsSyncPayload
  categories: SettingsSyncCategories
  ignoredKeys?: ReadonlySet<string>
  resolutions: Readonly<Record<string, SettingsSyncConflictChoice>>
  reviewedById: ReadonlyMap<string, SettingsSyncConflictItem>
}): Readonly<Record<string, SettingsSyncConflictChoice>> | undefined {
  const probe = threeWayMergePayloads({
    base: args.base,
    local: args.local,
    remote: args.remote,
    categories: args.categories,
    conflictPolicy: 'prefer-remote',
    ignoredKeys: args.ignoredKeys
  })
  const filtered: Record<string, SettingsSyncConflictChoice> = {}
  for (const conflict of probe.conflicts) {
    const choice = args.resolutions[conflict.id]
    const reviewed = args.reviewedById.get(conflict.id)
    if (
      choice &&
      reviewed &&
      deepEqualSyncValue(reviewed.baseValue, conflict.baseValue) &&
      deepEqualSyncValue(reviewed.localValue, conflict.localValue) &&
      deepEqualSyncValue(reviewed.remoteValue, conflict.remoteValue)
    ) {
      filtered[conflict.id] = choice
    }
  }
  return Object.keys(filtered).length > 0 ? filtered : undefined
}

export function collectCompleteConflictSet(args: {
  base: SettingsSyncPayload | null
  local: SettingsSyncPayload
  remote: SettingsSyncPayload
  categories: SettingsSyncCategories
  ignoredKeys?: ReadonlySet<string>
  activeResolutions?: Readonly<Record<string, SettingsSyncConflictChoice>>
  currentConflicts: readonly SettingsSyncConflictItem[]
}): SettingsSyncConflictItem[] {
  const probeConflicts = args.activeResolutions
    ? threeWayMergePayloads({
        base: args.base,
        local: args.local,
        remote: args.remote,
        categories: args.categories,
        conflictPolicy: 'prefer-remote',
        ignoredKeys: args.ignoredKeys
      }).conflicts
    : []
  const byId = new Map<string, SettingsSyncConflictItem>()
  for (const item of [...probeConflicts, ...args.currentConflicts]) {
    byId.set(item.id, item)
  }
  return Array.from(byId.values())
}

export const MAX_CONFLICT_RETRIES = 3

export function sleepWithJitter(attempt: number): Promise<void> {
  const baseMs = 50 * 3 ** attempt
  const jitterMs = Math.floor(Math.random() * 40)
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, baseMs + jitterMs)
    timer.unref?.()
  })
}

export type ReconcileHost = {
  readonly sessionHost: SettingsSyncSessionHost
  readonly fetchImpl?: typeof fetch
  readonly getPersisted: () => PersistedSettingsSyncState
  readonly extractLocal: () => {
    payload: SettingsSyncPayload
    effectiveCategories: SettingsSyncCategories
    unsyncableKeybindingPaths: string[]
  }
  readonly saveBackupRecord: (
    backup: SettingsSyncBackupRecord,
    meta: { reason: SettingsSyncBackupSummary['reason']; pinned: boolean; changedKeyCount: number }
  ) => Promise<void>
  readonly applyLocally: (
    ctx: ConnectedCloudContext,
    payload: SettingsSyncPayload,
    options: {
      saveBackup: boolean
      backupReason?: SettingsSyncBackupSummary['reason']
      pinnedBackup?: boolean
      revision?: number
      syncGeneration?: number
      expectedLocalBefore?: SettingsSyncPayload
      replaceAll?: boolean
    }
  ) => Promise<ApplyPayloadResult>
  readonly commitSuccess: (
    ctx: ConnectedCloudContext,
    snapshot: SettingsSyncSnapshot,
    etag: string | null,
    enabled: boolean,
    precomputedLocalHash: string | null,
    appliedCategories?: SettingsSyncCategories,
    skippedKeys?: readonly string[]
  ) => Promise<void>
  readonly recordPendingConflicts: (
    ctx: ConnectedCloudContext,
    conflicts: SettingsSyncPendingConflicts
  ) => Promise<void>
  readonly handleCloudClearedRemotely: (
    ctx: ConnectedCloudContext,
    syncGeneration: number,
    revision: number
  ) => Promise<void>
  readonly markSilentNoOpSynced: (args: { silent: boolean; nextLocalHash?: string }) => void
  readonly scheduleLocalPush: () => void
}

export async function uploadPayloadOrConflict(
  host: ReconcileHost,
  ctx: ConnectedCloudContext,
  args: {
    expectedRevision: number
    expectedSyncGeneration?: number
    reinitialize?: boolean
    payload: SettingsSyncPayload
  }
): Promise<UploadSyncedSettingsResult> {
  const persisted = host.getPersisted()
  return withFencedSession(host.sessionHost, ctx, (session) =>
    uploadSyncedSettings(
      ctx.cloudConfig,
      session,
      {
        expectedRevision: args.expectedRevision,
        expectedSyncGeneration: args.expectedSyncGeneration,
        reinitialize: args.reinitialize,
        clientId: persisted.clientId,
        machineLabel: persisted.deviceLabel,
        platform: currentPlatform(),
        payload: args.payload
      },
      { fetchImpl: host.fetchImpl }
    )
  )
}

export async function uploadPayload(
  host: ReconcileHost,
  ctx: ConnectedCloudContext,
  args: {
    expectedRevision: number
    expectedSyncGeneration?: number
    reinitialize?: boolean
    payload: SettingsSyncPayload
  }
): Promise<{ snapshot: SettingsSyncSnapshot; etag: string | null; unchanged: boolean }> {
  const res = await uploadPayloadOrConflict(host, ctx, args)
  if (res.status === 'cleared') {
    throw new SettingsSyncRequestError(409, 'cloud_cleared')
  }
  if (res.status === 'corrupt') {
    throw new SettingsSyncRequestError(409, 'cloud_corrupt')
  }
  if (res.status !== 'ok') {
    throw new Error('Cloud settings changed concurrently. Please retry.')
  }
  return { snapshot: res.snapshot, etag: res.etag, unchanged: res.unchanged }
}
