import type { ManagedDataAccountProvider, ManagedDataAccountsState } from './managed-account-types'
import { previewAccountSwitch } from './account-switch-preview'

export function previewProfileSwitches(
  provider: ManagedDataAccountProvider,
  state: ManagedDataAccountsState,
  isPaused: (id: string) => boolean,
  cooldowns: Readonly<Record<string, number>> | undefined,
  now: number
) {
  const active = state.accounts.find((account) => account.id === state.activeAccountId)
  // The system default is outside the saved profile rotation.
  if (!active) {
    return []
  }
  // OpenCode and OpenCode 2 share a pool. A model with an integration prefix
  // requires that integration on both profiles. Unprefixed models use the full pool.
  const integrations = provider === 'opencode' ? [...new Set(active.integrations)] : []
  return [...integrations, null].map((integration) => ({
    integration,
    preview: previewAccountSwitch(state.accounts, active.id, (account) => {
      if (integration && !account.integrations.includes(integration)) {
        return 'integration'
      }
      if (isPaused(account.id)) {
        return 'paused'
      }
      if (account.signedOutAt !== undefined) {
        return 'signed-out'
      }
      if ((cooldowns?.[account.id] ?? 0) > now) {
        return 'cooldown'
      }
      return { quotaKnown: false }
    })
  }))
}
