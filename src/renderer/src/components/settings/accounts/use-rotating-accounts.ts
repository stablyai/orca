import type { AutomaticAccountSwitchProvider } from '#shared/agent-accounts/automatic-switch-providers'
import type {
  ClaudeRateLimitAccountsState,
  CodexRateLimitAccountsState
} from '#shared/agent-accounts/managed-account-types'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { useAgyAccountList } from '@/runtime/provider-accounts/sign-in/agy-account-list-store'
import { getProviderAccountRuntime } from '../../provider-accounts/provider-account-visibility'
import type { ManagedDataAccounts } from './use-managed-data-accounts'

const HOST = { runtime: 'host' } as const

/** Whether a provider has two or more saved accounts to switch between on this machine, whichever
 *  rows are in view. Accounts inside WSL never switch automatically. */
export function useRotatingAccounts({
  owner,
  claude,
  codex,
  data,
  antigravityOff
}: {
  owner: RuntimeClientTarget
  claude: ClaudeRateLimitAccountsState
  codex: CodexRateLimitAccountsState
  data: ManagedDataAccounts
  /** Reads Antigravity's list even where no row does, because the page then names it. */
  antigravityOff: boolean
}): (provider: AutomaticAccountSwitchProvider) => boolean {
  const antigravity = useAgyAccountList(owner, HOST, { follow: antigravityOff })
  return (provider) => {
    if (provider === 'claude' || provider === 'codex') {
      const { accounts } = provider === 'claude' ? claude : codex
      return (
        accounts.filter((account) => getProviderAccountRuntime(account).runtime === 'host').length >
        1
      )
    }
    const saved = provider === 'antigravity' ? antigravity.state : data.accounts[provider]
    return (saved?.accounts.length ?? 0) > 1
  }
}
