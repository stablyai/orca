import { getDefaultPersistedState } from '../../shared/orca-profiles/constants'
import {
  SETTINGS_SYNC_CATEGORIES,
  type SettingsSyncActionResult,
  type SettingsSyncCategories,
  type SettingsSyncConflictChoice,
  type SettingsSyncPendingChoice,
  type SettingsSyncSnapshot,
  type SettingsSyncState,
  type SettingsSyncStatus,
  type SettingsSyncStrategy
} from '../../shared/settings-sync/settings-sync-types'
import { extractPortablePayload } from '../../shared/settings-sync/settings-sync-allowlist'
import {
  canonicalizeSyncPayload,
  diffSyncPayloads,
  filterPayloadByCategories
} from '../../shared/settings-sync/settings-sync-merge'
import { fetchSyncedSettings } from './settings-sync-client'
import type { PersistedSettingsSyncState } from './settings-sync-state-store'
import { hasAnyEnabledCategory, payloadSha256 } from './settings-sync-status-and-errors'
import {
  requireConnectedCloudContext,
  withFencedSession,
  type ConnectedCloudContext,
  type SettingsSyncSessionHost
} from './settings-sync-session'
import type { ApplyPayloadHost } from './settings-sync-apply'
import { applyFirstSyncStrategy } from './settings-sync-first-sync'
import {
  performSteadyStateSync,
  uploadPayload,
  type ReconcileHost
} from './settings-sync-reconcile'
export {
  runClearCloud,
  runResolveConflicts,
  runSignOutReset
} from './settings-sync-conflict-actions'

export type SettingsSyncActionContext = {
  readonly sessionHost: SettingsSyncSessionHost
  readonly applyHost: ApplyPayloadHost
  readonly reconcileHost: ReconcileHost
  readonly fetchImpl?: typeof fetch
  readonly getProfileId: () => string | null
  readonly userDataPath: string
  readonly ensureLoaded: () => Promise<void>
  readonly getPersisted: () => PersistedSettingsSyncState
  readonly setPersisted: (next: PersistedSettingsSyncState) => void
  readonly savePersistedState: () => Promise<void>
  readonly refreshBackupCount: () => Promise<void>
  readonly getStatus: () => SettingsSyncStatus
  readonly isConnected: () => boolean
  readonly setSyncing: () => void
  readonly getPendingFirstSyncChoice: () => SettingsSyncPendingChoice | null
  readonly setPendingFirstSyncChoice: (choice: SettingsSyncPendingChoice | null) => void
  readonly setCloudProbe: (probe: {
    available: boolean
    updatedAt: number | null
    updatedBy: SettingsSyncStatus['cloudSnapshotUpdatedBy']
  }) => void
  readonly getPendingDeleteRetryTarget: () => { syncGeneration: number; revision: number } | null
  readonly setPendingDeleteRetryTarget: (
    target: { syncGeneration: number; revision: number } | null
  ) => void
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
    appliedCategories?: SettingsSyncCategories,
    skippedKeys?: readonly string[]
  ) => Promise<void>
  readonly handleOperationError: (error: unknown) => SettingsSyncActionResult
}

function isLocalProfilePristine(
  localPayload: ReturnType<ReconcileHost['extractLocal']>['payload'],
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

export async function runEnableSync(
  ctrl: SettingsSyncActionContext,
  options: {
    strategy?: SettingsSyncStrategy
    resolutions?: Readonly<Record<string, SettingsSyncConflictChoice>>
  } = {}
): Promise<SettingsSyncActionResult> {
  await ctrl.ensureLoaded()
  const ctx = requireConnectedCloudContext(ctrl.sessionHost)
  if (!ctx.ok) {
    return { ok: false, status: ctrl.getStatus(), error: ctx.error }
  }
  const persisted = ctrl.getPersisted()
  if (!hasAnyEnabledCategory(persisted.categories)) {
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
    const {
      payload: localPayload,
      effectiveCategories,
      unsyncableKeybindingPaths
    } = ctrl.reconcileHost.extractLocal()
    const localHash = payloadSha256(localPayload)

    const existingChoice = ctrl.getPendingFirstSyncChoice()
    if (!remote.exists || !remote.snapshot) {
      // Never silently reinitialize a cleared/corrupt head when the user confirmed a review of an older active copy.
      if (existingChoice && (options.strategy || options.resolutions)) {
        ctrl.setPendingFirstSyncChoice(null)
        ctrl.resetTransientState('idle')
        ctrl.emitStatus()
        return {
          ok: false,
          status: ctrl.getStatus(),
          error:
            remote.state === 'cleared'
              ? 'Cloud settings were deleted while you were reviewing changes. Turn on Settings Sync again to upload this computer’s settings.'
              : 'Cloud settings changed while you were reviewing. Try turning on Settings Sync again.'
        }
      }
      const needsReinit = remote.state === 'cleared' || remote.state === 'corrupt'
      const uploaded = await uploadPayload(ctrl.reconcileHost, ctx, {
        expectedRevision: remote.revision,
        expectedSyncGeneration: remote.syncGeneration,
        reinitialize: needsReinit,
        payload: localPayload
      })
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

    const combinedIgnored = [...persisted.ignoredKeys, ...unsyncableKeybindingPaths]
    const ignoredSet = combinedIgnored.length ? new Set(combinedIgnored) : undefined
    const diff = diffSyncPayloads({
      base: persisted.baseSnapshot,
      local: localPayload,
      remote: remote.snapshot.payload,
      categories: effectiveCategories,
      ignoredKeys: ignoredSet,
      remoteUpdatedAt: remote.snapshot.updatedAt,
      remoteUpdatedBy: remote.snapshot.updatedBy
    })

    // Verify review freshness if the user confirmed a strategy from a pending choice dialog.
    const choiceIsStale =
      Boolean(options.strategy && existingChoice) &&
      (existingChoice!.remoteRevision !== remote.snapshot.revision ||
        existingChoice!.remoteSyncGeneration !== remote.snapshot.syncGeneration ||
        existingChoice!.localFingerprint !== localHash)

    if ((diff.totalDifferences > 0 && !options.strategy) || choiceIsStale) {
      ctrl.resetTransientState('idle')
      ctrl.setPendingFirstSyncChoice({
        remoteSyncGeneration: remote.snapshot.syncGeneration,
        remoteRevision: remote.snapshot.revision,
        localFingerprint: localHash,
        isLocalPristine: isLocalProfilePristine(
          localPayload,
          effectiveCategories,
          persisted.ignoredKeys
        ),
        diff
      })
      ctrl.emitStatus()
      return { ok: true, needsFirstSyncChoice: true, status: ctrl.getStatus() }
    }

    const result = await applyFirstSyncStrategy(
      ctrl.reconcileHost,
      ctx,
      remote.snapshot,
      remote.etag,
      options.strategy ?? 'merge-prefer-cloud',
      options.resolutions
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
  const remainingConflicts = persisted.pendingConflicts
    ? persisted.pendingConflicts.items.filter((item) => next[item.category])
    : null
  const nextPendingConflicts =
    persisted.pendingConflicts && remainingConflicts && remainingConflicts.length > 0
      ? { ...persisted.pendingConflicts, items: remainingConflicts }
      : null
  ctrl.setPersisted({
    ...persisted,
    categories: next,
    baseSnapshot: nextBase,
    pendingConflicts: nextPendingConflicts,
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
  if (persisted.pendingConflicts) {
    return { ok: true, hasConflicts: true, status: ctrl.getStatus() }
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
      hasConflicts: result.hasConflicts,
      status: ctrl.getStatus()
    }
  } catch (error) {
    return ctrl.handleOperationError(error)
  }
}
