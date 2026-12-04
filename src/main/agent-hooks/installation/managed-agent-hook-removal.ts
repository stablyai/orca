import type { CodexManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import type {
  AgentHookInstallStatus,
  AgentHookTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-types'

export async function removeHooksForDisabledAgents(options: {
  agents: readonly AgentHookTarget[]
  accounts: readonly CodexManagedAccount[]
  shouldRemove?: (agent: AgentHookTarget) => boolean
  removeLocal: () => Promise<AgentHookInstallStatus[]>
}): Promise<AgentHookInstallStatus[]> {
  const { agents, accounts, removeLocal, shouldRemove = () => true } = options
  const removeCodex = agents.includes('codex')
  const remove = async (): Promise<AgentHookInstallStatus[]> => {
    const results = await removeLocal()
    const failedAccounts =
      removeCodex && accounts.length
        ? await import('../../codex/hooks/installation/codex-saved-account-hook-removal.js').then(
            ({ removeSavedHostCodexAccountHooks }) =>
              removeSavedHostCodexAccountHooks(accounts, () => shouldRemove('codex'))
          )
        : []
    const failedGuests =
      process.platform === 'win32'
        ? await import('../wsl-relay/wsl-guest-hook-removal.js').then(
            ({ removeRunningWslGuestHooks }) =>
              removeRunningWslGuestHooks(agents, accounts, shouldRemove)
          )
        : new Set<AgentHookTarget>()
    return results.map((status) => {
      if (status.state === 'error') {
        return status
      }
      if (status.agent === 'codex' && failedAccounts.length) {
        return {
          ...status,
          configPath: failedAccounts[0],
          state: 'error',
          detail: 'Could not remove hooks from every saved Codex account.'
        }
      }
      return failedGuests.has(status.agent)
        ? {
            ...status,
            state: 'error',
            detail: 'Could not remove hooks from every running WSL distro.'
          }
        : status
    })
  }
  if (!removeCodex) {
    return remove()
  }
  const { withCodexTrustGrantLedgerCleanup } =
    await import('../../codex/trust/grants/codex-trust-grant-ledger.js')
  return withCodexTrustGrantLedgerCleanup(remove)
}
