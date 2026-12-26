import { existsSync } from 'node:fs'
import type { CodexManagedAccount } from '../../../../shared/agent-accounts/managed-account-types'
import type { Store } from '../../../persistence/loading-store/store'
import {
  findCodexAccount,
  normalizeCodexRuntimeSelection
} from '../../account-management/runtime-selection'
import type { SharedMirrorBaseline } from '../credentials/shared-mirror-baseline'
import type { SharedRuntimeAuthFile } from '../credentials/shared-runtime-auth-file'
import type { SystemDefaultAuthMirror } from '../credentials/system-default-auth-mirror'
import type { SharedCodexHomeLayout } from '../shared-codex-home-layout'
import { writeCodexHostSelectionPointer } from '../codex-profile-pointer'
import { getWslManagedHomePath } from '../wsl/wsl-managed-accounts'
import type { HostAccountHistory } from './host-account-history'
import type { HostAccountSelection } from './host-account-selection'

/** Brings the shared mirror's login, or the selected account's own home, in line with the selection. */
export class HostSelectionSync {
  constructor(
    private readonly deps: {
      store: Pick<Store, 'getSettings'>
      layout: Pick<SharedCodexHomeLayout, 'getRuntimeAuthPath' | 'getHostSelectionPointerPath'>
      runtimeAuth: SharedRuntimeAuthFile
      systemAuthMirror: Pick<
        SystemDefaultAuthMirror,
        'captureSystemDefaultSnapshot' | 'restoreSystemDefaultSnapshot' | 'syncWithSystemDefault'
      >
      baseline: SharedMirrorBaseline
      selection: HostAccountSelection
      history: Pick<HostAccountHistory, 'prepare' | 'importInBackground'>
    }
  ) {}

  startFromSavedSelection(): void {
    const settings = this.deps.store.getSettings()
    const activeAccount = findCodexAccount(
      settings.codexManagedAccounts,
      normalizeCodexRuntimeSelection(settings).host
    )
    // WSL selection must not make cold-start reconciliation treat host auth as previously managed.
    this.deps.baseline.startFrom(
      getWslManagedHomePath(activeAccount) ? null : normalizeCodexRuntimeSelection(settings).host
    )
  }

  sync(launchEnv?: NodeJS.ProcessEnv): void {
    const { selection, baseline, layout, runtimeAuth, systemAuthMirror } = this.deps
    const selfContainedAccount = selection.getSelfContainedAccount()
    if (selfContainedAccount) {
      // Per-account auth must bypass the shared mirror's snapshot and read-back machinery.
      this.syncSelfContainedAccount(selfContainedAccount)
      return
    }
    const settings = this.deps.store.getSettings()
    if (baseline.isSelfContainedHomeInUse) {
      baseline.leaveSelfContainedHome()
      if (selection.isSystemDefaultRealHomeSelected(launchEnv)) {
        this.writeSelectionPointer(null)
        return
      }
    }
    if (selection.isSystemDefaultRealHomeSelected(launchEnv)) {
      if (!baseline.isSystemDefault) {
        baseline.leaveManagedMirror()
      }
      this.writeSelectionPointer(null)
      return
    }
    const runtimeAuthExistedBeforeSync = existsSync(layout.getRuntimeAuthPath())
    if (baseline.isSystemDefault) {
      systemAuthMirror.captureSystemDefaultSnapshot({ force: false })
    }
    const activeAccount = findCodexAccount(
      settings.codexManagedAccounts,
      normalizeCodexRuntimeSelection(settings).host
    )
    if (activeAccount) {
      // Remaining accounts are WSL-local, so host synchronization only drops its baseline.
      baseline.discard()
      this.writeSelectionPointer(null)
      return
    }
    if (normalizeCodexRuntimeSelection(settings).host) {
      selection.deselect(settings)
    }
    this.writeSelectionPointer(null)
    // Restore snapshots only when leaving managed selection; later syncs follow current system auth.
    if (!baseline.isSystemDefault) {
      systemAuthMirror.restoreSystemDefaultSnapshot({ detectExternalLogin: true })
      baseline.startFrom(null)
    } else if (!runtimeAuthExistedBeforeSync) {
      const logoutMarkerStatus = runtimeAuth.getLogoutMarkerStatus()
      if (logoutMarkerStatus.kind === 'applies') {
        runtimeAuth.lastWrittenAuthJson = null
      } else if (
        logoutMarkerStatus.kind === 'system-default-changed' &&
        logoutMarkerStatus.systemDefaultAuthJson !== null
      ) {
        systemAuthMirror.restoreSystemDefaultSnapshot({ detectExternalLogin: false })
      } else if (logoutMarkerStatus.kind === 'system-default-changed') {
        // Preserve a later system logout instead of restoring stale snapshot credentials.
        systemAuthMirror.captureSystemDefaultSnapshot({ force: true })
        runtimeAuth.persistLogoutMarker(null)
        runtimeAuth.lastWrittenAuthJson = null
      } else if (runtimeAuth.lastWrittenAuthJson === null) {
        // Seed the runtime home once from system auth without changing ~/.codex.
        systemAuthMirror.restoreSystemDefaultSnapshot({ detectExternalLogin: false })
      } else {
        runtimeAuth.persistLogoutMarker()
      }
    } else {
      runtimeAuth.clearLogoutMarker()
      systemAuthMirror.syncWithSystemDefault()
    }
  }

  // Per-account homes own auth refreshes in place; selection needs no shared-mirror read-back.
  private syncSelfContainedAccount(account: CodexManagedAccount): void {
    const resolved = this.deps.selection.resolveHome(account)
    if (resolved.kind === 'indeterminate') {
      // Transient read failures must preserve selection (#STA-4422).
      return
    }
    const perAccountHome = resolved.kind === 'owned' ? resolved.homePath : null
    if (perAccountHome) {
      this.deps.baseline.adoptSelfContainedAccount(account.id)
      this.writeSelectionPointer(perAccountHome)
      // Link history at selection so the next launch finds it done.
      void this.deps.history.prepare(perAccountHome)
      this.deps.history.importInBackground()
      return
    }
    this.deps.selection.clear(account)
    this.writeSelectionPointer(null)
  }

  /** Rewrites the host Codex selection pointer file without touching shared-mirror auth. */
  syncSelectionPointer(): void {
    const selfContainedAccount = this.deps.selection.getSelfContainedAccount()
    if (selfContainedAccount) {
      const resolved = this.deps.selection.resolveHome(selfContainedAccount)
      if (resolved.kind === 'indeterminate') {
        return
      }
      this.writeSelectionPointer(resolved.kind === 'owned' ? resolved.homePath : null)
      return
    }
    this.writeSelectionPointer(null)
  }

  private writeSelectionPointer(selectedHomePath: string | null): void {
    const hasHostManagedAccounts = this.deps.store
      .getSettings()
      .codexManagedAccounts.some((account) => !getWslManagedHomePath(account))
    try {
      writeCodexHostSelectionPointer(
        this.deps.layout.getHostSelectionPointerPath(),
        hasHostManagedAccounts,
        selectedHomePath
      )
    } catch (error) {
      console.warn('[codex-runtime-home] Could not update the Codex account pointer:', error)
    }
  }

  trySync(): void {
    try {
      this.sync()
    } catch (error) {
      console.warn('[codex-runtime-home] Failed to sync runtime auth state:', error)
    }
  }
}
