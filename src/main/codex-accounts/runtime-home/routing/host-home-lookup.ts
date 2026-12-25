import { join } from 'node:path'
import type { CodexManagedAccount } from '../../../../shared/agent-accounts/managed-account-types'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import {
  getOrcaUserDataPath,
  getSystemCodexHomePath,
  resolveOrcaManagedCodexHomePath
} from '../../../codex/configuration/homes/codex-home-paths'
import { getCodexPaneAccount } from '../../../codex/configuration/homes/codex-pane-account-registry'
import type { Store } from '../../../persistence/loading-store/store'
import type { CodexMirroredHomeStatus } from '../runtime-home-service-types'
import type { SharedCodexHomeLayout } from '../shared-codex-home-layout'
import { getWslManagedHomePath } from '../wsl/wsl-managed-accounts'
import type { HostAccountSelection } from './host-account-selection'

/** Finds the Codex homes that hold sessions, hooks or settings; it never changes the selection. */
export class HostHomeLookup {
  constructor(
    private readonly store: Pick<Store, 'getSettings'>,
    private readonly layout: Pick<SharedCodexHomeLayout, 'getRuntimeHomePath'>,
    private readonly selection: Omit<HostAccountSelection, 'clear' | 'deselect'>
  ) {}

  getSessionDiscoveryHomes(): string[] {
    // Transcript polling must resolve the mirror path without creating it.
    const homes = [resolveOrcaManagedCodexHomePath()]
    if (
      this.selection.isSystemDefaultRealHomeSelected() ||
      this.selection.getSelfContainedAccount()
    ) {
      // Include real-home history even when nested Orca inherits a managed CODEX_HOME.
      homes.push(getSystemCodexHomePath())
    }
    for (const perAccountHome of this.selection.getAccountHomes()) {
      homes.push(perAccountHome)
    }
    return homes.filter((home, index) => homes.indexOf(home) === index)
  }

  /** Resolve config-mirror status without side effects; a ready null path means no mirror runs. */
  async getMirroredHomeForStatus(): Promise<CodexMirroredHomeStatus> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const selfContainedAccount = this.selection.getSelfContainedAccount()
      if (selfContainedAccount) {
        const resolved = await this.selection.resolveHomeAsync(selfContainedAccount)
        const current = this.selection.getSelfContainedAccount()
        if (
          current?.id !== selfContainedAccount.id ||
          current.managedHomePath !== selfContainedAccount.managedHomePath
        ) {
          continue
        }
        if (resolved.kind === 'indeterminate') {
          // An unreadable home cannot claim the healthy no-mirror status.
          return { kind: 'unavailable' }
        }
        return { kind: 'ready', homePath: resolved.kind === 'owned' ? resolved.homePath : null }
      }
      if (this.selection.isSystemDefaultRealHomeSelected()) {
        return { kind: 'ready', homePath: null }
      }
      return {
        kind: 'ready',
        homePath: join(getOrcaUserDataPath(), 'codex-runtime-home', 'home')
      }
    }
    return { kind: 'unavailable' }
  }

  /** Read-only host-account home for session discovery; null means no trusted host-account home. */
  getSelectedAccountHome(): string | null {
    const selfContainedAccount = this.selection.getSelfContainedAccount()
    return selfContainedAccount ? this.selection.getTrustedHomePath(selfContainedAccount) : null
  }

  /** Trust-gates host previews without changing WSL routing or durable account state. */
  async resolveInactiveAccountHome(
    account: CodexManagedAccount
  ): Promise<{ kind: 'ready'; homePath: string } | { kind: 'skip' }> {
    if (account.managedHomeRuntime === 'wsl' || getWslManagedHomePath(account)) {
      return { kind: 'ready', homePath: account.managedHomePath }
    }
    const resolved = await this.selection.resolveHomeAsync(account)
    return resolved.kind === 'owned'
      ? { kind: 'ready', homePath: resolved.homePath }
      : { kind: 'skip' }
  }

  getRetainedPaneHookHomes(ptyIds: readonly string[]): string[] {
    const settings = this.store.getSettings()
    const homes = new Map<string, string>()
    for (const ptyId of ptyIds) {
      const record = getCodexPaneAccount(ptyId)
      if (!record || record.selectionKey !== 'host') {
        continue
      }
      if (record.homeRoute === undefined || record.homeRoute === 'shared-home') {
        const homePath = this.layout.getRuntimeHomePath()
        homes.set(normalizeRuntimePathForComparison(homePath), homePath)
        continue
      }
      if (record.homeRoute !== 'account-home' || !record.accountId) {
        continue
      }
      const account = settings.codexManagedAccounts.find(
        (candidate) => candidate.id === record.accountId
      )
      if (!account || getWslManagedHomePath(account)) {
        continue
      }
      const homePath = this.selection.getTrustedHomePath(account)
      if (homePath) {
        homes.set(normalizeRuntimePathForComparison(homePath), homePath)
      }
    }
    return [...homes.values()]
  }
}
