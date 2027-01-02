import type { AutomaticAccountSwitchProvider } from '#shared/agent-accounts/automatic-switch-providers'
import type {
  ClaudeRateLimitAccountsState,
  CodexRateLimitAccountsState
} from '#shared/agent-accounts/managed-account-types'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { useAgyAccountList } from '@/runtime/provider-accounts/sign-in/agy-account-list-store'
import { getProviderAccountRuntime } from '../../provider-accounts/provider-account-visibility'
import { cliLoginIsSaved } from './add-cli-login'
import type { ManagedDataAccounts } from './use-managed-data-accounts'

const HOST = { runtime: 'host' } as const

/** Whether the CLI login is one more account Orca can switch away from, in use right now or not: a
 *  subscription, and not one that is saved too. Antigravity and profile agents only ever leave a saved account. */
function cliLoginRotates(
  provider: 'claude' | 'codex',
  claudeAccounts: ClaudeRateLimitAccountsState,
  codexAccounts: CodexRateLimitAccountsState
): boolean {
  const codexLogin = codexAccounts.systemDefault?.authKind
  const login =
    provider === 'claude'
      ? claudeAccounts.systemDefaultEmail !== undefined
      : // A host names no login it can't read, such as one in the keyring.
        codexLogin !== 'api-key' && codexLogin !== 'none'
  const accountRuntime = { ...HOST, label: '' }
  return (
    login && cliLoginIsSaved(provider, { claudeAccounts, codexAccounts, accountRuntime }) !== true
  )
}

/** Whether a provider has two or more accounts to switch between here. Accounts inside WSL never switch
 *  automatically, so their view has none; the profile agents show this computer's own in every view. */
export function useRotatingAccounts({
  owner,
  runtime,
  claude,
  codex,
  data,
  antigravityOff
}: {
  owner: RuntimeClientTarget
  /** Whose accounts the page shows. */
  runtime: 'host' | 'wsl'
  claude: ClaudeRateLimitAccountsState
  codex: CodexRateLimitAccountsState
  data: ManagedDataAccounts
  /** Reads Antigravity's list even where no row does, because the page then names it. */
  antigravityOff: boolean
}): (provider: AutomaticAccountSwitchProvider) => boolean {
  const antigravity = useAgyAccountList(owner, HOST, { follow: antigravityOff })
  return (provider) => {
    if (
      runtime === 'wsl' &&
      (provider === 'claude' || provider === 'codex' || provider === 'antigravity')
    ) {
      return false
    }
    if (provider === 'claude' || provider === 'codex') {
      const { accounts } = provider === 'claude' ? claude : codex
      const saved = accounts.filter(
        (account) => getProviderAccountRuntime(account).runtime === 'host'
      ).length
      return saved > 1 || (saved === 1 && cliLoginRotates(provider, claude, codex))
    }
    const saved = provider === 'antigravity' ? antigravity.state : data.accounts[provider]
    return (saved?.accounts.length ?? 0) > 1
  }
}
