import type { Store } from '../persistence/loading-store/store'
import type { KeybindingService } from '../keybindings/keybinding-service'
import type { OrcaAccountService } from '../orca-profiles/orca-account-service'
import type {
  SettingsSyncActionResult,
  SettingsSyncCategories,
  SettingsSyncStatus,
  SettingsSyncStrategy
} from '../../shared/settings-sync/settings-sync-types'
import { createDefaultPersistedSyncState } from './settings-sync-state-store'
import {
  applyPayloadLocally,
  type ApplyPayloadHost,
  type SettingsSyncSideEffectApplier
} from './settings-sync-apply'
import type { ReconcileHost } from './settings-sync-reconcile'
import {
  runClearCloud,
  runEnableSync,
  runSetCategories,
  runSyncNow,
  runUndoLastSync,
  type SettingsSyncActionContext
} from './settings-sync-actions'
import { SettingsSyncScheduler } from './settings-sync-scheduler'
import { SettingsSyncStateController } from './settings-sync-controller'

export type { SettingsSyncSideEffectApplier }

export type SettingsSyncServiceOptions = {
  readonly store: Pick<
    Store,
    'getSettings' | 'updateSettings' | 'getUI' | 'updateUI' | 'onStateWritten'
  >
  readonly orcaAccount: Pick<OrcaAccountService, 'getAuthStatus'>
  readonly userDataPath: string
  readonly keybindings?: Pick<KeybindingService, 'getSnapshot' | 'getPath' | 'reload'>
  readonly isPackaged?: boolean
  readonly fetchImpl?: typeof fetch
  readonly applySideEffects?: SettingsSyncSideEffectApplier
  readonly onStatusChanged?: (status: SettingsSyncStatus) => void
}

export class SettingsSyncService {
  private readonly state: SettingsSyncStateController
  private readonly scheduler: SettingsSyncScheduler
  private readonly actionCtx: SettingsSyncActionContext

  constructor(options: SettingsSyncServiceOptions) {
    this.state = new SettingsSyncStateController(options, () =>
      this.scheduler.refreshUiFingerprint()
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
      triggerSilentSync: () => {
        void this.syncNow({ silent: true })
      }
    })
    const applyHost: ApplyPayloadHost = {
      store: options.store,
      keybindings: options.keybindings,
      sessionHost: this.state.sessionHost,
      getCategories: () => this.state.persisted.categories,
      saveBackupRecord: async (backup) => {
        this.state.persisted = { ...this.state.persisted, lastBackupBeforePull: backup }
        await this.state.savePersistedState()
      },
      setApplyingRemote: (applying) => {
        this.state.isApplyingRemote = applying
      },
      refreshUiFingerprint: () => this.scheduler.refreshUiFingerprint(),
      applySideEffects: options.applySideEffects
    }
    const reconcileHost: ReconcileHost = {
      sessionHost: this.state.sessionHost,
      fetchImpl: options.fetchImpl,
      getPersisted: () => this.state.persisted,
      extractLocal: () => this.state.extractLocalPayload(),
      applyLocally: (ctx, payload, applyOptions) =>
        applyPayloadLocally(applyHost, ctx, payload, applyOptions),
      commitSuccess: (ctx, snapshot, etag, enabled, precomputedLocalHash, appliedCategories) =>
        this.state.commitSyncSuccess(
          ctx,
          snapshot,
          etag,
          enabled,
          precomputedLocalHash,
          appliedCategories
        ),
      markSilentNoOpSynced: ({ silent, nextLocalHash }) => {
        const hadError = this.state.errorMessage !== null || this.state.runtimeState === 'offline'
        this.state.persisted = {
          ...this.state.persisted,
          lastSyncedAt: Date.now(),
          ...(nextLocalHash !== undefined ? { lastSyncedHash: nextLocalHash } : {})
        }
        this.state.runtimeState = 'synced'
        this.state.errorMessage = null
        this.state.errorCode = null
        if (!silent || hadError) {
          this.state.emitStatus()
        }
      },
      scheduleLocalPush: () => this.scheduler.scheduleLocalPush()
    }
    this.actionCtx = {
      sessionHost: this.state.sessionHost,
      applyHost,
      reconcileHost,
      fetchImpl: options.fetchImpl,
      ensureLoaded: () => this.state.ensureLoaded(),
      getPersisted: () => this.state.persisted,
      setPersisted: (next) => {
        this.state.persisted = next
      },
      savePersistedState: () => this.state.savePersistedState(),
      getStatus: () => this.state.getStatus(),
      isConnected: () => this.state.isConnected(),
      setSyncing: () => this.state.setSyncing(),
      setPendingFirstSyncChoice: (choice) => {
        this.state.pendingFirstSyncChoice = choice
      },
      resetTransientState: (state) => this.state.resetTransientState(state),
      clearTimers: () => this.scheduler.clearTimers(),
      refreshTimers: () => this.scheduler.refreshTimers(),
      emitStatus: () => this.state.emitStatus(),
      commitSyncSuccess: (ctx, snapshot, etag, enabled, precomputedLocalHash, appliedCategories) =>
        this.state.commitSyncSuccess(
          ctx,
          snapshot,
          etag,
          enabled,
          precomputedLocalHash,
          appliedCategories
        ),
      handleOperationError: (error) => this.state.handleOperationError(error)
    }
  }

  start(): void {
    this.scheduler.start()
  }

  dispose(): void {
    this.state.disposed = true
    this.state.accountEpoch += 1
    this.scheduler.dispose()
  }

  notifyKeybindingsChanged(): void {
    if (
      !this.state.disposed &&
      !this.state.isApplyingRemote &&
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
      }
    })
  }

  signOutStarted(): void {
    this.state.accountEpoch += 1
    this.scheduler.clearTimers()
    this.state.resetTransientState('idle')
    this.state.emitStatus()
  }

  signOutFinished(): Promise<void> {
    this.state.accountEpoch += 1
    this.scheduler.clearTimers()
    return this.state.runExclusive(async () => {
      if (this.state.disposed) {
        return
      }
      await this.state.ensureLoaded()
      const p = this.state.persisted
      const hadSyncData =
        p.enabled ||
        p.baseSnapshot !== null ||
        p.lastRemoteSnapshot !== null ||
        p.lastBackupBeforePull !== null ||
        p.lastSyncedRevision > 0
      this.state.persisted = {
        ...createDefaultPersistedSyncState(null),
        categories: { ...p.categories }
      }
      this.state.resetTransientState('idle')
      if (hadSyncData) {
        await this.state.savePersistedState()
      }
      this.state.emitStatus()
    })
  }

  async getStatusAsync(): Promise<SettingsSyncStatus> {
    await this.state.ensureLoaded()
    return this.state.getStatus()
  }

  getStatus(): SettingsSyncStatus {
    return this.state.getStatus()
  }

  enable(strategy?: SettingsSyncStrategy): Promise<SettingsSyncActionResult> {
    return this.state.runExclusive(() => runEnableSync(this.actionCtx, strategy))
  }

  cancelFirstSync(): Promise<SettingsSyncActionResult> {
    return this.state.runExclusive(async () => {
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
    return this.state.runExclusive(async () => {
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
    const { result, shouldTriggerSync } = await this.state.runExclusive(() =>
      runSetCategories(this.actionCtx, patch)
    )
    return shouldTriggerSync ? this.syncNow({ silent: true }) : result
  }

  syncNow(options: { silent?: boolean } = {}): Promise<SettingsSyncActionResult> {
    return this.state.runExclusive(() => runSyncNow(this.actionCtx, options.silent === true))
  }

  undoLastSync(): Promise<SettingsSyncActionResult> {
    return this.state.runExclusive(() => runUndoLastSync(this.actionCtx))
  }

  clearCloud(): Promise<SettingsSyncActionResult> {
    return this.state.runExclusive(() => runClearCloud(this.actionCtx))
  }
}
