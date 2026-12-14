import type { Store } from '../persistence/loading-store/store'
import type { KeybindingService } from '../keybindings/keybinding-service'
import type { OrcaAccountService } from '../orca-profiles/orca-account-service'
import type {
  SettingsSyncActionResult,
  SettingsSyncBackupSummary,
  SettingsSyncCategories,
  SettingsSyncConflictChoice,
  SettingsSyncHistoryEntry,
  SettingsSyncStatus,
  SettingsSyncStrategy
} from '../../shared/settings-sync/settings-sync-types'
import { sanitizeDisplayLabel } from './settings-sync-client-http'
import type { SettingsSyncSideEffectApplier } from './settings-sync-apply'
import {
  runClearCloud,
  runEnableSync,
  runResolveConflicts,
  runSetCategories,
  runSignOutReset,
  runSyncNow,
  type SettingsSyncActionContext
} from './settings-sync-actions'
import {
  runListBackups,
  runListCloudHistory,
  runProbeCloudOnboarding,
  runRestoreBackup,
  runRestoreCloudRevision,
  runUndoLastSync
} from './settings-sync-history-actions'
import { SettingsSyncScheduler } from './settings-sync-scheduler'
import { SettingsSyncStateController } from './settings-sync-controller'
import { buildSettingsSyncActionContext } from './settings-sync-wiring'

export type { SettingsSyncSideEffectApplier }

export type SettingsSyncServiceOptions = {
  readonly store: Pick<
    Store,
    'getSettings' | 'updateSettings' | 'getUI' | 'updateUI' | 'onStateWritten'
  > & {
    readonly flushPendingOrThrowAsync?: (options?: {
      drainToStableGeneration?: boolean
      trackedOnly?: boolean
    }) => Promise<void>
    readonly flushOrThrow?: () => void | Promise<void>
  }
  readonly orcaAccount: Pick<OrcaAccountService, 'getAuthStatus'>
  readonly userDataPath: string
  readonly keybindings?: Pick<KeybindingService, 'getSnapshot' | 'getPath' | 'reload'>
  readonly isPackaged?: boolean
  readonly fetchImpl?: typeof fetch
  readonly applySideEffects?: SettingsSyncSideEffectApplier
  readonly onStatusChanged?: (status: SettingsSyncStatus) => void
  readonly onDispose?: () => void
}

export class SettingsSyncService {
  private readonly state: SettingsSyncStateController
  private readonly scheduler: SettingsSyncScheduler
  private readonly actionCtx: SettingsSyncActionContext

  constructor(private readonly options: SettingsSyncServiceOptions) {
    this.state = new SettingsSyncStateController(
      options,
      () => this.scheduler.refreshUiFingerprint(),
      () => this.scheduler.clearTimers(),
      () => this.scheduler.scheduleRateLimitWake()
    )
    this.scheduler = new SettingsSyncScheduler({
      store: options.store,
      isDisposed: () => this.state.disposed,
      isLoaded: () => this.state.loaded,
      isApplyingRemote: () => this.state.isApplyingRemote,
      isEnabled: () => this.state.persisted.enabled,
      canAutoSync: () => this.state.canAutoSync(),
      getRateLimitUntil: () => this.state.rateLimitUntil,
      getLastSyncedHash: () => this.state.persisted.lastSyncedHash,
      extractLocalPayload: () => this.state.extractLocalPayload().payload,
      ensureLoaded: () => this.state.ensureLoaded(),
      triggerSilentSync: () => this.syncNow({ silent: true }),
      waitForInFlight: () => this.state.waitForIdle(),
      probeCloudOnStartup: () => this.probeCloudOnboarding()
    })
    this.actionCtx = buildSettingsSyncActionContext({
      options,
      state: this.state,
      scheduler: this.scheduler
    })
  }

  start(): void {
    this.scheduler.start()
  }

  dispose(): void {
    this.state.disposed = true
    this.state.accountEpoch += 1
    this.scheduler.dispose()
    this.options.onDispose?.()
  }

  flushBeforeQuit(): Promise<void> {
    return this.scheduler.flushBeforeQuit()
  }

  notifyKeybindingsChanged(): void {
    const applyingKb = this.state.isApplyingRemote || this.state.isApplyingKeybindings
    if (!applyingKb) {
      this.scheduler.bumpLocalChangeGeneration()
    }
    if (
      !this.state.disposed &&
      !applyingKb &&
      this.state.persisted.enabled &&
      this.state.persisted.categories.keybindings
    ) {
      this.scheduler.scheduleLocalPush()
    }
  }

  notifyWindowFocused(): void {
    this.scheduler.notifyWindowFocused()
  }

  accountChanged(): Promise<void> {
    this.state.accountEpoch += 1
    this.state.pendingSignOut = null
    this.scheduler.clearTimers()
    return this.state.runExclusive(async () => {
      if (this.state.disposed) {
        return
      }
      await this.state.reloadForActiveProfile()
      this.state.resetTransientState('idle')
      this.scheduler.refreshTimers()
      this.state.emitStatus()
      if (this.state.canAutoSync()) {
        void this.syncNow({ silent: true })
      } else if (this.state.isConnected() && !this.state.persisted.enabled) {
        void this.probeCloudOnboarding()
      }
    })
  }

  signOutStarted(): void {
    this.state.accountEpoch += 1
    const profileId =
      this.state.profileId ?? this.options.orcaAccount.getAuthStatus().activeProfileId
    this.state.pendingSignOut = { epoch: this.state.accountEpoch, profileId }
    this.scheduler.clearTimers()
    this.state.resetTransientState('idle')
    this.state.emitStatus()
  }

  signOutFinished(): Promise<void> {
    const signOutOwner = this.state.pendingSignOut
    const expectedEpoch = signOutOwner?.epoch ?? this.state.accountEpoch + 1
    const targetProfileId =
      signOutOwner?.profileId ??
      this.state.profileId ??
      this.options.orcaAccount.getAuthStatus().activeProfileId
    if (!signOutOwner) {
      this.state.accountEpoch += 1
    }
    this.scheduler.clearTimers()
    return this.state.runExclusive(async () => {
      if (this.state.disposed) {
        return
      }
      // If a replacement sign-in superseded this sign-out while revocation was in flight, never clear the new session.
      if (signOutOwner && this.state.accountEpoch !== expectedEpoch) {
        return
      }
      this.state.pendingSignOut = null
      await runSignOutReset(this.actionCtx, targetProfileId)
    })
  }

  private runAccountAction(
    fn: () => Promise<SettingsSyncActionResult>
  ): Promise<SettingsSyncActionResult> {
    return this.state.runForCurrentAccount(fn, () => ({
      ok: false,
      status: this.state.getStatus(),
      error: 'Orca account changed while Settings Sync was in progress.'
    }))
  }

  private probeCloudOnboarding(): Promise<void> {
    return this.state.runForCurrentAccount(
      () => runProbeCloudOnboarding(this.actionCtx),
      () => undefined
    )
  }

  async getStatusAsync(): Promise<SettingsSyncStatus> {
    await this.state.ensureLoaded()
    return this.state.getStatus()
  }

  getStatus(): SettingsSyncStatus {
    return this.state.getStatus()
  }

  enable(
    strategyOrOpts?:
      | SettingsSyncStrategy
      | {
          strategy?: SettingsSyncStrategy
          resolutions?: Readonly<Record<string, SettingsSyncConflictChoice>>
          reviewed?: {
            remoteSyncGeneration: number
            remoteRevision: number
            localFingerprint: string
          }
        }
  ): Promise<SettingsSyncActionResult> {
    const opts =
      typeof strategyOrOpts === 'string' ? { strategy: strategyOrOpts } : (strategyOrOpts ?? {})
    return this.runAccountAction(() => runEnableSync(this.actionCtx, opts))
  }

  cancelFirstSync(): Promise<SettingsSyncActionResult> {
    return this.runAccountAction(async () => {
      await this.state.ensureLoaded()
      this.state.pendingFirstSyncChoice = null
      if (this.state.runtimeState !== 'syncing') {
        this.state.runtimeState = 'idle'
      }
      this.state.emitStatus()
      return { ok: true, status: this.state.getStatus() }
    })
  }

  disable(): Promise<SettingsSyncActionResult> {
    return this.runAccountAction(async () => {
      await this.state.ensureLoaded()
      this.scheduler.clearTimers()
      this.state.persisted = { ...this.state.persisted, enabled: false }
      await this.state.savePersistedState()
      this.state.resetTransientState('disabled')
      this.state.emitStatus()
      return { ok: true, status: this.state.getStatus() }
    })
  }

  async setCategories(patch: Partial<SettingsSyncCategories>): Promise<SettingsSyncActionResult> {
    const outcome = await this.state.runForCurrentAccount(
      () => runSetCategories(this.actionCtx, patch),
      () => ({
        result: {
          ok: false,
          status: this.state.getStatus(),
          error: 'Orca account changed while Settings Sync was in progress.'
        },
        shouldTriggerSync: false
      })
    )
    return outcome.shouldTriggerSync ? this.syncNow({ silent: true }) : outcome.result
  }

  setIgnoredKeys(keys: string[]): Promise<SettingsSyncActionResult> {
    return this.runAccountAction(async () => {
      await this.state.ensureLoaded()
      const clean = Array.from(
        new Set(keys.filter((k) => typeof k === 'string' && /^[A-Za-z0-9_.:/-]{1,450}$/.test(k)))
      )
        .slice(0, 256)
        .sort()
      this.state.persisted = { ...this.state.persisted, ignoredKeys: clean, lastEtag: null }
      await this.state.savePersistedState()
      this.state.emitStatus()
      return { ok: true, status: this.state.getStatus() }
    })
  }

  setDeviceLabel(label: string | null): Promise<SettingsSyncActionResult> {
    return this.runAccountAction(async () => {
      await this.state.ensureLoaded()
      const sanitized = label ? (sanitizeDisplayLabel(label)?.slice(0, 60) ?? null) : null
      this.state.persisted = { ...this.state.persisted, deviceLabel: sanitized }
      await this.state.savePersistedState()
      this.state.emitStatus()
      return { ok: true, status: this.state.getStatus() }
    })
  }

  syncNow(options: { silent?: boolean } = {}): Promise<SettingsSyncActionResult> {
    return this.runAccountAction(() => runSyncNow(this.actionCtx, options.silent === true))
  }

  resolveConflicts(
    resolutions: Readonly<Record<string, SettingsSyncConflictChoice>>
  ): Promise<SettingsSyncActionResult> {
    return this.runAccountAction(() => runResolveConflicts(this.actionCtx, resolutions))
  }

  undoLastSync(): Promise<SettingsSyncActionResult> {
    return this.runAccountAction(() => runUndoLastSync(this.actionCtx))
  }

  listBackups(): Promise<SettingsSyncBackupSummary[]> {
    return this.state.runExclusive(() => runListBackups(this.actionCtx))
  }

  restoreBackup(args: {
    backupId: string
    mode: 'pause' | 'push'
  }): Promise<SettingsSyncActionResult> {
    return this.runAccountAction(() => runRestoreBackup(this.actionCtx, args))
  }

  listCloudHistory(): Promise<SettingsSyncHistoryEntry[]> {
    return this.state.runExclusive(() => runListCloudHistory(this.actionCtx))
  }

  restoreCloudRevision(args: {
    revision: number
    mode: 'pause' | 'push'
  }): Promise<SettingsSyncActionResult> {
    return this.runAccountAction(() => runRestoreCloudRevision(this.actionCtx, args))
  }

  clearCloud(): Promise<SettingsSyncActionResult> {
    return this.runAccountAction(() => runClearCloud(this.actionCtx))
  }
}
