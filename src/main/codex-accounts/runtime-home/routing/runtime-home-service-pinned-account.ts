import { ManagedCodexHomeTemporarilyUnavailableError } from '../../managed-homes/host-codex-managed-home-ownership'
import { CodexPinnedAccountUnavailableError } from '../../managed-homes/codex-pinned-account-error'
import type { CodexHomeLaunchOptions } from '../runtime-home-service-types'
import { CodexRuntimeHomeManagedHome } from './runtime-home-service-managed-home'

/** Launches pinned to a saved host account (a bot's): its own home, never the selection's. */
export abstract class CodexRuntimeHomePinnedAccount extends CodexRuntimeHomeManagedHome {
  /** A pinned launch's home: that saved host account's own, refused rather than replaced when unusable. */
  protected resolvePinnedManagedHostHome(accountId: string): string {
    const account = this.store
      .getSettings()
      .codexManagedAccounts.find((candidate) => candidate.id === accountId)
    if (!account) {
      throw new CodexPinnedAccountUnavailableError(accountId, 'missing')
    }
    if (this.getWslManagedHomePath(account)) {
      throw new CodexPinnedAccountUnavailableError(accountId, 'wsl')
    }
    const resolved = this.resolveSelfContainedManagedHome(account)
    if (resolved.kind === 'indeterminate') {
      throw new ManagedCodexHomeTemporarilyUnavailableError()
    }
    if (resolved.kind === 'untrusted') {
      throw new CodexPinnedAccountUnavailableError(accountId, 'untrusted')
    }
    return resolved.homePath
  }

  // Leaves the selection and the shared mirror's auth bookkeeping alone: other chats still follow them.
  protected preparePinnedManagedHomeForLaunch(
    accountId: string,
    deferConfigSync?: CodexHomeLaunchOptions['deferConfigSync']
  ): string {
    return this.materializeManagedHomeForLaunch(
      this.resolvePinnedManagedHostHome(accountId),
      deferConfigSync
    )
  }
}
