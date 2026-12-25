import { getClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { accountHoldsNoLogin } from '../../../claude-accounts/selection/claude-account-selection-sync'
import { readClaudeSystemDefaultSignInIssue } from '../../../claude-accounts/selection/claude-system-default-sign-in'
import {
  claudeLaunchAccountId,
  type ClaudeHostFolders
} from '../../../../shared/agent-accounts/claude/claude-pane-account-folder'
import type { ClaudeAccountPin } from '../../../../shared/agent-accounts/claude/claude-account-pin'
import type { ClaudeSessionMoveRefusal } from '../../../../shared/agent-accounts/claude/claude-session-move'
import { carriesClaudeEnvLogin } from '../../../../shared/agent-accounts/claude/claude-profile-routing'

export type PinnedAccount = { pin: ClaudeAccountPin; accountId: string | null }
/** What System default's last awaited sign-in check found. */
export type SystemDefaultCheck = { email: string | undefined; otherLogin: boolean }

/** A missing or expired System default login; one Orca cannot read, or a login in the terminal's
 *  recorded launch env, which a System default pin keeps, is not refused. */
export async function claudeSystemDefaultNeedsSignIn(
  home: string | undefined,
  email: string | undefined,
  launchEnv: Record<string, string> | undefined
): Promise<boolean> {
  return (
    !carriesClaudeEnvLogin(launchEnv, process.platform) &&
    !!home &&
    !!(await readClaudeSystemDefaultSignInIssue(home, email).catch(() => undefined))
  )
}

/** What the host's selection refuses as well: a folder with no login, or with another account's. */
export function claudeFolderNeedsSignIn(
  host: Pick<ClaudeHostFolders, 'accounts'>,
  accountId: string
): boolean {
  return (
    host.accounts.some((account) => account.id === accountId && account.needsSignIn === true) ||
    !getClaudeProfileRouter()?.accountLogin(accountId)
  )
}

/** A pin that lost its login meanwhile. A folder whose account signed out would launch signed out
 *  and read as System default's organization; System default lost the account an earlier check
 *  found, unless another login stands in for it. */
export function claudePinLostSignIn(
  { pin, accountId }: PinnedAccount,
  host: ClaudeHostFolders,
  checked: SystemDefaultCheck | undefined
): boolean {
  if (pin.kind === 'system-default') {
    return (
      !!checked &&
      !checked.otherLogin &&
      checked.email !== undefined &&
      host.systemDefaultEmail === undefined
    )
  }
  return (
    accountId !== null &&
    (claudeLaunchAccountId(host, accountId) !== accountId ||
      claudeFolderNeedsSignIn(host, accountId))
  )
}

/** The host folder `accountId` launches in, set up for a resume; an account whose own folder
 *  holds no login runs on System default when that login is the account's. */
export async function claudeAccountPinFor(
  accountId: string | null,
  getAccounts: () => Pick<ClaudeHostFolders, 'accounts'>
): Promise<PinnedAccount | { refusal: ClaudeSessionMoveRefusal }> {
  if (accountId === null) {
    return { pin: { kind: 'system-default' }, accountId: null }
  }
  const router = getClaudeProfileRouter()
  const saved = router?.savedAccount(accountId)
  if (!router || !saved || saved.managedAuthRuntime === 'wsl') {
    return { refusal: 'account_unavailable' }
  }
  if (router.coveredBySystemDefault(accountId)) {
    return { pin: { kind: 'system-default' }, accountId: null }
  }
  if (claudeFolderNeedsSignIn(getAccounts(), accountId)) {
    return { refusal: 'needs_sign_in' }
  }
  try {
    const configDir = await router.prepareAccount(accountId)
    // A store with no login, not even a refreshable one, would launch the terminal signed out.
    if (await accountHoldsNoLogin(configDir).catch(() => false)) {
      return { refusal: 'needs_sign_in' }
    }
    return { pin: { kind: 'config-dir', configDir }, accountId }
  } catch {
    return { refusal: 'account_unavailable' }
  }
}
