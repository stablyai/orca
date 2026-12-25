import { existsSync } from 'node:fs'
import { normalizeCodexRuntimeSelection } from '../account-management/runtime-selection'
import type { CodexAccountSelectionTarget } from '../../../shared/agent-accounts/codex/codex-selection-lane'
import { recoverInterruptedGuardedFileOperation } from '../../filesystem/atomic-file-publication'
import { CodexRuntimeHomeWsl } from './wsl/runtime-home-service-wsl'

export abstract class CodexRuntimeHomeSync extends CodexRuntimeHomeWsl {
  syncForCurrentSelection(
    target?: CodexAccountSelectionTarget,
    launchEnv?: NodeJS.ProcessEnv
  ): void {
    if (target?.runtime === 'wsl') {
      this.startLegacyWslAuthDrain(this.resolveWslDefaultTarget(target))
      return
    }

    const selfContainedAccount = this.getSelfContainedManagedHostAccount()
    if (selfContainedAccount) {
      // Per-account auth must bypass the shared mirror's snapshot and read-back machinery.
      this.syncSelfContainedManagedSelection(selfContainedAccount)
      return
    }
    const settings = this.store.getSettings()
    if (this.lastHostAccountUsedSelfContainedHome) {
      // Discard the legacy baseline without adopting stale mirror bytes from a self-contained account.
      this.lastHostAccountUsedSelfContainedHome = false
      this.lastSyncedAccountId = null
      this.runtimeAuth.lastWrittenAuthJson = null
      if (this.isHostSystemDefaultRealHomeSelected(launchEnv)) {
        return
      }
    }
    if (this.isHostSystemDefaultRealHomeSelected(launchEnv)) {
      // Defer retained-pane auth reconciliation until durable provenance can establish ownership.
      if (this.lastSyncedAccountId !== null) {
        this.sharedAuthRefreshBlockedByManagedTransition = true
        this.lastSyncedAccountId = null
        this.runtimeAuth.lastWrittenAuthJson = null
      }
      return
    }
    const runtimeAuthExistedBeforeSync = existsSync(this.homeLayout.getRuntimeAuthPath())
    if (this.lastSyncedAccountId === null) {
      this.systemAuthMirror.captureSystemDefaultSnapshot({ force: false })
    }
    const activeAccount = this.getActiveAccount(
      settings.codexManagedAccounts,
      normalizeCodexRuntimeSelection(settings).host
    )
    if (activeAccount) {
      // Remaining accounts are WSL-local, so host synchronization only drops its baseline.
      this.lastSyncedAccountId = null
      this.runtimeAuth.lastWrittenAuthJson = null
      return
    }
    if (normalizeCodexRuntimeSelection(settings).host) {
      this.store.updateSettings({
        activeCodexManagedAccountId: null,
        activeCodexManagedAccountIdsByRuntime: {
          ...normalizeCodexRuntimeSelection(settings),
          host: null
        }
      })
    }
    // Restore snapshots only when leaving managed selection; later syncs follow current system auth.
    if (this.lastSyncedAccountId !== null) {
      this.systemAuthMirror.restoreSystemDefaultSnapshot({ detectExternalLogin: true })
      this.lastSyncedAccountId = null
    } else if (!runtimeAuthExistedBeforeSync) {
      const logoutMarkerStatus = this.runtimeAuth.getLogoutMarkerStatus()
      if (logoutMarkerStatus.kind === 'applies') {
        this.runtimeAuth.lastWrittenAuthJson = null
      } else if (
        logoutMarkerStatus.kind === 'system-default-changed' &&
        logoutMarkerStatus.systemDefaultAuthJson !== null
      ) {
        this.systemAuthMirror.restoreSystemDefaultSnapshot({ detectExternalLogin: false })
      } else if (logoutMarkerStatus.kind === 'system-default-changed') {
        // Preserve a later system logout instead of restoring stale snapshot credentials.
        this.systemAuthMirror.captureSystemDefaultSnapshot({ force: true })
        this.runtimeAuth.persistLogoutMarker(null)
        this.runtimeAuth.lastWrittenAuthJson = null
      } else if (this.runtimeAuth.lastWrittenAuthJson === null) {
        // Seed the runtime home once from system auth without changing ~/.codex.
        this.systemAuthMirror.restoreSystemDefaultSnapshot({ detectExternalLogin: false })
      } else {
        this.runtimeAuth.persistLogoutMarker()
      }
    } else {
      this.runtimeAuth.clearLogoutMarker()
      this.systemAuthMirror.syncWithSystemDefault()
    }
  }

  // Fresh credentials from add or reauth invalidate the shared-mirror baseline.
  clearLastWrittenAuthJson(
    accountId = normalizeCodexRuntimeSelection(this.store.getSettings()).host
  ): void {
    if (accountId === normalizeCodexRuntimeSelection(this.store.getSettings()).host) {
      this.runtimeAuth.lastWrittenAuthJson = null
    }
  }

  clearSystemDefaultSnapshot(): void {
    this.systemAuthMirror.clearSystemDefaultSnapshot()
  }

  protected syncLegacySharedSystemDefaultAuthForRetainedPanes(): void {
    if (this.sharedAuthRefreshBlockedByManagedTransition || this.lastSyncedAccountId !== null) {
      this.sharedAuthRefreshBlockedByManagedTransition = false
      return
    }
    this.systemAuthMirror.refreshForRetainedPanes()
  }

  // A null system baseline allows one mirror-login import; recording the baseline ends eligibility.
  protected copyMirrorLoginIntoEmptySystemHome(): void {
    if (process.platform !== 'win32') {
      return
    }
    try {
      const provenance = this.runtimeAuthProvenance.resolveStatus()
      const runtimeAuth = this.runtimeAuthProvenance.readRuntimeAuth()
      if (
        provenance.kind !== 'committed' ||
        provenance.provenance.owner !== 'system-default' ||
        provenance.provenance.authJson !== null ||
        runtimeAuth === null
      ) {
        return
      }
      const copied = this.systemAuthMirror.writeSystemDefaultAuth(runtimeAuth, {
        expectedContents: null
      })
      // Record even declined copies so a later logout cannot resurrect this stale login (#5370).
      this.runtimeAuthProvenance.persist({ owner: 'system-default', authJson: runtimeAuth })
      if (copied) {
        this.systemAuthMirror.captureSystemDefaultSnapshot({ force: true })
      }
    } catch (error) {
      console.warn('[codex-runtime-home] Failed to copy the mirror login into ~/.codex:', error)
    }
  }

  protected safeSyncForCurrentSelection(): void {
    try {
      this.syncForCurrentSelection()
    } catch (error) {
      console.warn('[codex-runtime-home] Failed to sync runtime auth state:', error)
    }
  }

  protected safeRecoverInterruptedRuntimeAuthOperation(): void {
    try {
      recoverInterruptedGuardedFileOperation(this.homeLayout.getRuntimeAuthPath(), {
        credential: true
      })
    } catch (error) {
      console.warn('[codex-runtime-home] Failed to recover interrupted auth update:', error)
    }
  }
}
