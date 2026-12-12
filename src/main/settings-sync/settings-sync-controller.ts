import { ensureActiveOrcaProfile } from '../orca-profiles/profile-index-store'
import { isManagedAuthBlocked } from '../../shared/orca-profiles/orca-managed-auth-gate'
import type {
  SettingsSyncActionResult,
  SettingsSyncCategories,
  SettingsSyncPendingChoice,
  SettingsSyncSnapshot,
  SettingsSyncState,
  SettingsSyncStatus
} from '../../shared/settings-sync/settings-sync-types'
import { filterPayloadByCategories } from '../../shared/settings-sync/settings-sync-merge'
import {
  createDefaultPersistedSyncState,
  readPersistedSettingsSyncState,
  writePersistedSettingsSyncState,
  type PersistedSettingsSyncState
} from './settings-sync-state-store'
import {
  buildSettingsSyncStatus,
  classifySyncError,
  extractLocalSyncPayload,
  hasAnyEnabledCategory,
  mergeBaselinePreservingSkipped,
  payloadSha256,
  SettingsSyncAbortedError
} from './settings-sync-status-and-errors'
import {
  assertSameAccount,
  type ConnectedCloudContext,
  type SettingsSyncSessionHost
} from './settings-sync-session'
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
  isApplyingRemote = false
  accountEpoch = 0
  rateLimitUntil = 0
  disposed = false
  private queueTail: Promise<void> = Promise.resolve()

  readonly sessionHost: SettingsSyncSessionHost

  constructor(
    readonly options: SettingsSyncServiceOptions,
    private readonly onUiFingerprintRefreshed: () => void
  ) {
    this.sessionHost = {
      orcaAccount: options.orcaAccount,
      userDataPath: options.userDataPath,
      isPackaged: options.isPackaged,
      getAccountEpoch: () => this.accountEpoch,
      isDisposed: () => this.disposed
    }
  }

  extractLocalPayload() {
    return extractLocalSyncPayload({
      store: this.options.store,
      keybindings: this.options.keybindings,
      categories: this.persisted.categories
    })
  }

  getStatus(): SettingsSyncStatus {
    return buildSettingsSyncStatus({
      orcaAccount: this.options.orcaAccount,
      persisted: this.persisted,
      runtimeState: this.runtimeState,
      errorMessage: this.errorMessage,
      errorCode: this.errorCode,
      pendingFirstSyncChoice: this.pendingFirstSyncChoice
    })
  }

  isConnected(): boolean {
    const auth = this.options.orcaAccount.getAuthStatus()
    return auth.state === 'connected' && Boolean(auth.cloud?.userId) && !isManagedAuthBlocked(auth)
  }

  canAutoSync(): boolean {
    return (
      !this.disposed &&
      this.persisted.enabled &&
      this.isConnected() &&
      hasAnyEnabledCategory(this.persisted.categories)
    )
  }

  resetTransientState(state: SettingsSyncState): void {
    this.pendingFirstSyncChoice = null
    this.errorMessage = null
    this.errorCode = null
    this.runtimeState = state
  }

  setSyncing(): void {
    this.runtimeState = 'syncing'
    this.errorMessage = null
    this.errorCode = null
    this.emitStatus()
  }

  emitStatus(): void {
    if (!this.disposed) {
      this.options.onStatusChanged?.(this.getStatus())
    }
  }

  async ensureLoaded(): Promise<void> {
    if (this.loaded) {
      return
    }
    if (!this.loadPromise) {
      this.loadPromise = this.reloadForActiveProfile().finally(() => {
        this.loadPromise = null
      })
    }
    await this.loadPromise
  }

  async reloadForActiveProfile(): Promise<void> {
    const active = ensureActiveOrcaProfile(this.options.userDataPath)
    const nextProfileId = active.profile.id
    if (!this.loaded || this.profileId !== nextProfileId) {
      this.profileId = nextProfileId
      this.persisted = await readPersistedSettingsSyncState(
        this.options.userDataPath,
        nextProfileId
      )
      this.loaded = true
    }
    const userId = active.profile.cloud?.userId ?? null
    if (userId && this.persisted.userId && this.persisted.userId !== userId) {
      this.persisted = createDefaultPersistedSyncState(userId)
      await this.savePersistedState()
    } else if (userId && this.persisted.userId === null) {
      this.persisted = { ...this.persisted, userId }
    }
    this.onUiFingerprintRefreshed()
  }

  async savePersistedState(): Promise<void> {
    if (this.disposed || !this.profileId) {
      return
    }
    try {
      await writePersistedSettingsSyncState(
        this.options.userDataPath,
        this.profileId,
        this.persisted
      )
    } catch (error) {
      console.error('[settings-sync] Failed to persist sync state:', error)
    }
  }

  async commitSyncSuccess(
    ctx: ConnectedCloudContext,
    snapshot: SettingsSyncSnapshot,
    etag: string | null,
    enabled: boolean,
    precomputedLocalHash: string | null = null,
    appliedCategories?: SettingsSyncCategories
  ): Promise<void> {
    assertSameAccount(this.sessionHost, ctx)
    const postApplyLocalHash =
      precomputedLocalHash ?? payloadSha256(this.extractLocalPayload().payload)
    const enabledBaseline = mergeBaselinePreservingSkipped(
      this.persisted.baseSnapshot,
      snapshot.payload,
      this.persisted.categories,
      appliedCategories ?? this.persisted.categories
    )
    const cleanFullRemote = filterPayloadByCategories(snapshot.payload, {
      appearance: true,
      terminal: true,
      editor: true,
      agents: true,
      workflows: true,
      keybindings: true
    })
    this.persisted = {
      ...this.persisted,
      userId: ctx.userId,
      enabled,
      lastSyncedRevision: snapshot.revision,
      lastSyncedAt: Date.now(),
      lastSyncedHash: postApplyLocalHash,
      lastEtag: etag,
      lastRemoteUpdatedAt: snapshot.updatedAt,
      lastRemoteUpdatedBy: snapshot.updatedBy,
      baseSnapshot: enabledBaseline,
      lastRemoteSnapshot: cleanFullRemote
    }
    await this.savePersistedState()
    this.runtimeState = 'synced'
    this.errorMessage = null
    this.errorCode = null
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
      this.rateLimitUntil = Date.now() + classified.retryAfterMs
    }
    this.emitStatus()
    return { ok: false, status: this.getStatus(), error: classified.errorMessage }
  }

  runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    const previous = this.queueTail
    let release = (): void => undefined
    this.queueTail = new Promise<void>((resolve) => {
      release = resolve
    })
    return (async () => {
      await previous
      try {
        return await fn()
      } finally {
        release()
      }
    })()
  }
}
