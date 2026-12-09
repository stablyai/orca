import { hasAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { getManagedDataAccountService } from '../../../managed-data-accounts/service'
import { MANAGED_DATA_ACCOUNT_PROVIDERS } from '../../../../shared/agent-accounts/managed-account-types'
import type { AccountsSnapshot, RuntimeAccountServices } from './runtime-account-controller'

export type RuntimeAccountsStreamSnapshot = {
  snapshot: AccountsSnapshot
  generations: readonly [number, number]
  usageRevision: number
}

export function readStreamDataAccountsSnapshot(): Pick<
  AccountsSnapshot,
  'opencode' | 'devin' | 'mistral-vibe'
> {
  const snapshot: Pick<AccountsSnapshot, 'opencode' | 'devin' | 'mistral-vibe'> = {}
  if (hasAppEnvironment()) {
    const service = getManagedDataAccountService()
    for (const provider of MANAGED_DATA_ACCOUNT_PROVIDERS) {
      try {
        snapshot[provider] = service.list(provider)
      } catch {
        // Optional unavailable evidence must not swallow another provider's committed change.
      }
    }
  }
  return snapshot
}

export async function readRuntimeAccountsSnapshot(
  services: RuntimeAccountServices,
  dataAccounts: () => Pick<AccountsSnapshot, 'opencode' | 'devin' | 'mistral-vibe'>
): Promise<RuntimeAccountsStreamSnapshot> {
  const { claudeAccounts, codexAccounts, rateLimits } = services
  let revision = 0
  const changed = (): void => {
    revision++
  }
  const unsubscribers = [claudeAccounts, codexAccounts].map((accounts) =>
    accounts.onAccountRenamed(changed)
  )
  if (hasAppEnvironment()) {
    unsubscribers.push(getManagedDataAccountService().onChanged(changed))
  }
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      const beforeRevision = revision
      const generations = rateLimits.getAccountRefreshGenerations()
      const accounts = {
        ...dataAccounts(),
        claude: claudeAccounts.listAccounts(),
        codex: await codexAccounts.listAccounts()
      }
      const { rateLimits: usage, usageRevision } = await rateLimits.getStateForAccountStream()
      const currentGenerations = rateLimits.getAccountRefreshGenerations()
      if (
        beforeRevision === revision &&
        generations.every((generation, index) => generation === currentGenerations[index])
      ) {
        return { snapshot: { ...accounts, rateLimits: usage }, generations, usageRevision }
      }
    }
    throw new Error('Accounts changed while reading the snapshot. Try again.')
  } finally {
    unsubscribers.forEach((unsubscribe) => unsubscribe())
  }
}
