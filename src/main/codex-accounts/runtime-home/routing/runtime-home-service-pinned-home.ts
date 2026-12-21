import { launchAccountFencedError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { isCodexHistorySharedAcrossAccounts } from './codex-history-sharing'
import {
  getSystemCodexHomePath,
  syncSystemCodexResourcesIntoManagedHome
} from '../../../codex/configuration/homes/codex-home-paths'
import { syncSystemConfigIntoManagedCodexHome } from '../../../codex/configuration/settings/codex-config-mirror'
import type { CodexAccountSelectionTarget } from '../../../../shared/agent-accounts/codex/codex-selection-lane'
import { ManagedCodexHomeTemporarilyUnavailableError } from '../../managed-homes/host-codex-managed-home-ownership'
import {
  pinnedAccountIdForLaunch,
  pinnedAccountUnavailable
} from '../../../providers/accounts/workspace-account-pin'
import { SYSTEM_DEFAULT_ACCOUNT_PIN } from '../../../../shared/agent-accounts/agent-account-pin'
import type { CodexManagedAccount } from '../../../../shared/agent-accounts/managed-account-types'
import { CodexRuntimeHomeRouting } from './runtime-home-service-home-routing'
import type { CodexHomeLaunchOptions } from '../runtime-home-service-types'

/** Homes a workspace or project pin decides for a launch, ahead of the host selection. */
export abstract class CodexRuntimeHomePinnedHome extends CodexRuntimeHomeRouting {
  /** The saved host account a launch's workspace, project or `--account` pins; a WSL one pins
   *  nothing, so the launch follows the selection, and a removed one refuses it. */
  getPinnedHostAccount(target?: CodexAccountSelectionTarget): CodexManagedAccount | null {
    if (target?.runtime === 'wsl') {
      return null
    }
    const accountId = this.pinnedAccountId(target)
    const account = this.store
      .getSettings()
      .codexManagedAccounts.find((saved) => saved.id === accountId)
    return account && !this.getWslManagedHomePath(account) ? account : null
  }

  private pinnedAccountId(target?: CodexAccountSelectionTarget): string | null {
    const accounts = this.store.getSettings().codexManagedAccounts
    return pinnedAccountIdForLaunch('codex', target, (id) => accounts.some((a) => a.id === id))
  }

  /** A host launch whose workspace or project pins System default, whatever the selection. */
  pinsHostSystemDefault(target?: CodexAccountSelectionTarget): boolean {
    return target?.runtime !== 'wsl' && this.pinnedAccountId(target) === SYSTEM_DEFAULT_ACCOUNT_PIN
  }

  /** True when a pin saved on this host decides the launch's home, not a selection. */
  hasHostAccountPin(target?: CodexAccountSelectionTarget): boolean {
    return this.getPinnedHostAccount(target) !== null || this.pinsHostSystemDefault(target)
  }

  /** A pinned home. Unlike a selected account it never moves or clears the selection, and it
   *  refuses rather than run the launch under another account. */
  protected resolvePinnedManagedHome(account: CodexManagedAccount): string {
    const resolved = this.resolveSelfContainedManagedHome(account)
    if (resolved.kind === 'indeterminate') {
      throw new ManagedCodexHomeTemporarilyUnavailableError()
    }
    if (resolved.kind === 'untrusted') {
      throw pinnedAccountUnavailable('codex')
    }
    return resolved.homePath
  }

  protected preparePinnedManagedHomeForLaunch(
    account: CodexManagedAccount,
    options?: CodexHomeLaunchOptions
  ): string {
    const homePath = this.resolvePinnedManagedHome(account)
    options?.assertHome?.(homePath)
    if (
      options?.reusePreparedLaunch &&
      !this.accountHistoryPasses.isPreparedForLaunch(
        homePath,
        isCodexHistorySharedAcrossAccounts(this.store.getSettings())
      )
    ) {
      throw launchAccountFencedError()
    }
    syncSystemCodexResourcesIntoManagedHome(homePath)
    if (options?.reusePreparedLaunch) {
      return homePath
    }
    const mirrorHomes = { runtimeHomePath: homePath, systemHomePath: getSystemCodexHomePath() }
    if (options?.deferConfigSync) {
      options.deferConfigSync(mirrorHomes)
    } else {
      syncSystemConfigIntoManagedCodexHome(mirrorHomes)
    }
    return homePath
  }
}
