import { launchAccountFencedError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { isCodexHistorySharedAcrossAccounts } from './codex-history-sharing'
import {
  getSystemCodexHomePath,
  resolveOrcaManagedCodexHomePath,
  syncSystemCodexResourcesIntoManagedHome
} from '../../../codex/configuration/homes/codex-home-paths'
import { hasCustomCodexHomeOverrideForLaunch } from '../../../codex/configuration/homes/codex-real-home-path'
import { syncSystemConfigIntoManagedCodexHome } from '../../../codex/configuration/settings/codex-config-mirror'
import type { CodexAccountSelectionTarget } from '../../../../shared/agent-accounts/codex/codex-selection-lane'
import { ManagedCodexHomeTemporarilyUnavailableError } from '../../managed-homes/host-codex-managed-home-ownership'
import {
  pinnedAccountIdForLaunch,
  pinnedAccountUnavailable
} from '../../../providers/accounts/workspace-account-pin'
import { SYSTEM_DEFAULT_ACCOUNT_PIN } from '../../../../shared/agent-accounts/agent-account-pin'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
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

  /** A pinned launch that first finishes linking that account's history. */
  protected async preparePinnedManagedHomeForLaunchAsync(
    pinned: CodexManagedAccount,
    target: CodexAccountSelectionTarget | undefined,
    options?: CodexHomeLaunchOptions
  ): Promise<string> {
    const pinnedHome = this.resolvePinnedManagedHome(pinned)
    // The sharing setting may change during a pass, so prepare until it held still.
    let shared: boolean | null = null
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const sharedNow = isCodexHistorySharedAcrossAccounts(this.store.getSettings())
      if (sharedNow === shared) {
        break
      }
      await this.prepareAccountHistory(pinnedHome, { forLaunch: true })
      shared = sharedNow
    }
    // The home whose history just finished, even if the pin changed during that pass; an account
    // removed meanwhile may keep its folder when deletion fails, so check it is still saved.
    if (!this.store.getSettings().codexManagedAccounts.some((saved) => saved.id === pinned.id)) {
      throw pinnedAccountUnavailable('codex')
    }
    return this.preparePinnedManagedHomeForLaunch(pinned, target, options)
  }

  protected async preparePinnedManagedHomeForLaunch(
    account: CodexManagedAccount,
    target: CodexAccountSelectionTarget | undefined,
    options?: CodexHomeLaunchOptions
  ): Promise<string> {
    const homePath = this.resolvePinnedManagedHome(account)
    if (options?.assertHome) {
      const pinBefore = this.getPinnedHostAccount(target)?.id
      await options.assertHome(homePath)
      // The pin or its home may move while the evidence is read; launch only the home it checked.
      if (
        this.getPinnedHostAccount(target)?.id !== pinBefore ||
        !this.store.getSettings().codexManagedAccounts.some((saved) => saved.id === account.id) ||
        normalizeRuntimePathForComparison(this.resolvePinnedManagedHome(account)) !==
          normalizeRuntimePathForComparison(homePath)
      ) {
        throw launchAccountFencedError()
      }
    }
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

  /** Resolve the launch home without side effects for catalog reads; null means real ~/.codex. */
  resolveHostCodexHomePathForLaunchReadOnly(
    launchEnv?: NodeJS.ProcessEnv,
    pinTarget?: CodexAccountSelectionTarget
  ): string | null {
    const pinned = this.getPinnedHostAccount(pinTarget)
    if (pinned) {
      return this.resolvePinnedManagedHome(pinned)
    }
    if (this.pinsHostSystemDefault(pinTarget)) {
      return null
    }
    const selfContainedAccount = this.getSelfContainedManagedHostAccount()
    if (selfContainedAccount) {
      const resolved = this.resolveSelfContainedManagedHome(selfContainedAccount)
      if (resolved.kind === 'owned') {
        return resolved.homePath
      }
      if (resolved.kind === 'indeterminate') {
        // Keep reads under the selected account; an unreadable home cannot imply system default.
        throw new ManagedCodexHomeTemporarilyUnavailableError()
      }
      // Predict launch's route after deselection while leaving the selection untouched.
      return !hasCustomCodexHomeOverrideForLaunch(launchEnv)
        ? null
        : resolveOrcaManagedCodexHomePath()
    }
    // Avoid getRuntimeHomePath(), which creates the mirror directory.
    return this.isHostSystemDefaultRealHomeSelected(launchEnv)
      ? null
      : resolveOrcaManagedCodexHomePath()
  }
}
