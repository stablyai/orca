import type {
  SettingsSyncActionResult,
  SettingsSyncCategories,
  SettingsSyncPendingChoice,
  SettingsSyncPendingConflicts,
  SettingsSyncSnapshot,
  SettingsSyncState,
  SettingsSyncStatus
} from '../../shared/settings-sync/settings-sync-types'
import {
  createDefaultPersistedSyncState,
  writePersistedSettingsSyncState,
  type PersistedSettingsSyncState
} from './settings-sync-state-store'
import { listSettingsSyncBackups } from './settings-sync-backups'
import {
  buildSettingsSyncStatus,
  classifySyncError,
  extractLocalSyncPayload,
  hasAnyEnabledCategory,
  isTerminalSyncErrorCode,
  payloadSha256,
  SettingsSyncAbortedError
} from './settings-sync-status-and-errors'
import {
  assertSameAccount,
  type ConnectedCloudContext,
  type SettingsSyncSessionHost
} from './settings-sync-session'
import { isSyncAccountConnected, type CloudProbeState } from './settings-sync-status'
import { flushSyncStoreOrThrow } from './settings-sync-apply'
import {
  buildClearedRemotelyState,
  buildCommittedPersistedState,
  hasProfileOrUserDrifted,
  loadProfileSyncState,
  runFencedAccountOperation
} from './settings-sync-commit'

import type { SettingsSyncServiceOptions } from './settings-sync-service'

export class SettingsSyncStateController {
  persisted: PersistedSettingsSyncState = createDefaultPersistedSyncState()
  profileId: string | null = null
  loaded = false
  loadPromise: Promise<void> | null = null
  runtimeState: SettingsSyncState = 'idle'
  errorMessage: string | null = null
  errorCode: string | null = null
  pendingFirstSyncChoice: SettingsSyncPendingChoice | null = null
  backupCount = 0
  cloudProbe: CloudProbeState = { available: false, updatedAt: null, updatedBy: null }
  isApplyingRemote = false
  isApplyingKeybindings = false
  pendingDiskFlush = false
  pendingDeleteRetryTarget: { syncGeneration: number; revision: number } | null = null
  accountEpoch = 0
  private expectedActionEpoch: number | null = null
  pendingSignOut: { epoch: number; profileId: string } | null = null
  disposed = false
  private queueTail: Promise<void> = Promise.resolve()

  readonly sessionHost: SettingsSyncSessionHost

  constructor(
    readonly options: SettingsSyncServiceOptions,
    private readonly onUiFingerprintRefreshed: () => void,
    private readonly onPauseAutoTimers: () => void,
    private readonly onRateLimitUpdated?: () => void
  ) {
    this.sessionHost = {
      orcaAccount: options.orcaAccount,
      userDataPath: options.userDataPath,
      isPackaged: options.isPackaged,
      getAccountEpoch: () => this.accountEpoch,
      isActionEpochStale: () =>
        this.expectedActionEpoch !== null && this.accountEpoch !== this.expectedActionEpoch,
      isSigningOut: () => this.pendingSignOut !== null,
      isDisposed: () => this.disposed
    }
  }

  get rateLimitUntil(): number {
    return this.persisted.rateLimitUntil
  }
  extractLocalPayload() {
    return extractLocalSyncPayload({
      store: this.options.store,
      keybindings: this.options.keybindings,
      categories: this.persisted.categories,
      ignoredKeys: this.persisted.ignoredKeys
    })
  }
  getStatus(): SettingsSyncStatus {
    return buildSettingsSyncStatus({
      orcaAccount: this.options.orcaAccount,
      persisted: this.persisted,
      runtimeState: this.runtimeState,
      errorMessage: this.errorMessage,
      errorCode: this.errorCode,
      pendingFirstSyncChoice: this.pendingFirstSyncChoice,
      backupCount: this.backupCount,
      cloudProbe: this.cloudProbe
    })
  }
  isConnected(): boolean {
    return isSyncAccountConnected(this.options.orcaAccount)
  }
  canAutoSync(): boolean {
    return (
      !this.disposed &&
      this.pendingSignOut === null &&
      this.persisted.enabled &&
      this.isConnected() &&
      hasAnyEnabledCategory(this.persisted.categories) &&
      this.persisted.pendingConflicts === null &&
      !isTerminalSyncErrorCode(this.errorCode)
    )
  }
  resetTransientState(state: SettingsSyncState): void {
    this.pendingFirstSyncChoice = null
    this.errorMessage = null
    this.errorCode = null
    this.runtimeState = state
  }
  setSyncing(): void {
    this.errorMessage = null
    this.errorCode = null
    this.runtimeState = 'syncing'
    this.emitStatus()
  }

  emitStatus(): void {
    if (!this.disposed) {
      this.options.onStatusChanged?.(this.getStatus())
    }
  }

  async ensureLoaded(): Promise<void> {
    if (
      this.loaded &&
      !hasProfileOrUserDrifted(
        this.profileId,
        this.persisted.userId,
        this.options.orcaAccount.getAuthStatus()
      )
    ) {
      return
    }
    this.loadPromise ??= this.reloadForActiveProfile().finally(() => {
      this.loadPromise = null
    })
    await this.loadPromise
  }

  async refreshBackupCount(): Promise<void> {
    if (!this.profileId || !this.persisted.userId) {
      this.backupCount = 0
      return
    }
    const backups = await listSettingsSyncBackups(
      this.options.userDataPath,
      this.profileId,
      this.persisted.userId
    ).catch(() => [])
    this.backupCount = backups.length
  }

  async reloadForActiveProfile(): Promise<void> {
    const auth = this.options.orcaAccount.getAuthStatus()
    const { persisted, switchedUser } = await loadProfileSyncState({
      userDataPath: this.options.userDataPath,
      nextProfileId: auth.activeProfileId,
      userId: auth.cloud?.userId ?? null,
      loaded: this.loaded,
      currentProfileId: this.profileId,
      currentPersisted: this.persisted
    })
    this.profileId = auth.activeProfileId
    this.persisted = persisted
    this.loaded = true
    if (switchedUser) {
      this.resetTransientState('idle')
      this.onPauseAutoTimers()
    }
    this.cloudProbe = { available: false, updatedAt: null, updatedBy: null }
    this.pendingDeleteRetryTarget = null
    await this.refreshBackupCount()
    this.onUiFingerprintRefreshed()
  }

  async savePersistedState(): Promise<void> {
    if (this.disposed || !this.profileId) {
      return
    }
    await writePersistedSettingsSyncState(this.options.userDataPath, this.profileId, this.persisted)
  }

  async commitSyncSuccess(
    ctx: ConnectedCloudContext,
    snapshot: SettingsSyncSnapshot,
    etag: string | null,
    enabled: boolean,
    precomputedLocalHash: string | null = null,
    appliedCategories?: SettingsSyncCategories,
    skippedKeys: readonly string[] = []
  ): Promise<void> {
    assertSameAccount(this.sessionHost, ctx)
    if (this.pendingDiskFlush) {
      await flushSyncStoreOrThrow(this.options.store)
      this.pendingDiskFlush = false
      assertSameAccount(this.sessionHost, ctx)
    }
    const postApplyLocalHash =
      precomputedLocalHash ?? payloadSha256(this.extractLocalPayload().payload)
    this.persisted = buildCommittedPersistedState({
      prev: this.persisted,
      userId: ctx.userId,
      snapshot,
      etag,
      enabled,
      postApplyLocalHash,
      appliedCategories,
      skippedKeys
    })
    this.cloudProbe = { available: false, updatedAt: null, updatedBy: null }
    this.pendingDeleteRetryTarget = null
    await this.savePersistedState()
    this.runtimeState = 'synced'
    this.errorMessage = null
    this.errorCode = null
    this.emitStatus()
  }

  async recordPendingConflicts(
    ctx: ConnectedCloudContext,
    conflicts: SettingsSyncPendingConflicts
  ): Promise<void> {
    assertSameAccount(this.sessionHost, ctx)
    this.persisted = { ...this.persisted, pendingConflicts: conflicts }
    await this.savePersistedState()
    this.onPauseAutoTimers()
    this.runtimeState = 'has-conflicts'
    this.errorMessage = null
    this.errorCode = null
    this.emitStatus()
  }

  async handleCloudClearedRemotely(
    ctx: ConnectedCloudContext,
    syncGeneration: number,
    revision: number
  ): Promise<void> {
    assertSameAccount(this.sessionHost, ctx)
    this.onPauseAutoTimers()
    this.persisted = buildClearedRemotelyState(this.persisted, syncGeneration, revision)
    await this.savePersistedState()
    this.runtimeState = 'cleared-remotely'
    this.errorCode = 'cleared_remotely'
    this.errorMessage =
      'Cloud settings were deleted from another computer. Sync was turned off here; your local settings are intact.'
    this.emitStatus()
  }

  handleOperationError(error: unknown): SettingsSyncActionResult {
    if (error instanceof SettingsSyncAbortedError) {
      this.runtimeState = 'idle'
      return { ok: false, status: this.getStatus(), error: error.message }
    }
    const classified = classifySyncError(error)
    this.runtimeState = classified.state
    this.errorCode = classified.errorCode
    this.errorMessage = classified.errorMessage
    if (classified.retryAfterMs) {
      this.persisted = { ...this.persisted, rateLimitUntil: Date.now() + classified.retryAfterMs }
      void this.savePersistedState().catch(() => undefined)
      this.onRateLimitUpdated?.()
    }
    if (isTerminalSyncErrorCode(classified.errorCode)) {
      this.onPauseAutoTimers()
    }
    this.emitStatus()
    return { ok: false, status: this.getStatus(), error: classified.errorMessage }
  }

  waitForIdle(): Promise<void> {
    return this.queueTail.catch(() => undefined)
  }

  runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    const done = this.queueTail.then(fn, fn)
    const settle = (): void => undefined
    this.queueTail = done.then(settle, settle)
    return done
  }

  runForCurrentAccount<T>(fn: () => Promise<T>, onStale: () => T): Promise<T> {
    const enqueuedEpoch = this.accountEpoch
    const enqueuedAuth = this.options.orcaAccount.getAuthStatus()
    return this.runExclusive(() =>
      runFencedAccountOperation({
        enqueuedEpoch,
        enqueuedAuth,
        isDisposed: () => this.disposed,
        getAccountEpoch: () => this.accountEpoch,
        getAuthStatus: () => this.options.orcaAccount.getAuthStatus(),
        ensureLoaded: () => this.ensureLoaded(),
        setExpectedEpoch: (epoch) => (this.expectedActionEpoch = epoch),
        fn,
        onStale
      })
    )
  }
}
