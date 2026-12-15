import { hasAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { getManagedDataAccountService } from '../../../managed-data-accounts/service'
import type { AccountsSnapshot, RuntimeAccountServices } from './runtime-account-services'

export type RuntimeAccountsStreamSnapshot = {
  snapshot: AccountsSnapshot
  generations: readonly [number, number]
  usageRevision: number
}

export function readStreamDataAccountsSnapshot(): Pick<AccountsSnapshot, 'opencode' | 'devin'> {
  const snapshot: Pick<AccountsSnapshot, 'opencode' | 'devin'> = {}
  if (hasAppEnvironment()) {
    const service = getManagedDataAccountService()
    for (const provider of ['opencode', 'devin'] as const) {
      try {
        snapshot[provider] = service.list(provider)
      } catch {
        // Optional unavailable evidence must not swallow another provider's committed change.
      }
    }
  }
  return snapshot
}

export async function readStreamDataAccountsAsync(): Promise<
  Pick<AccountsSnapshot, 'opencode' | 'devin'>
> {
  if (!hasAppEnvironment()) {
    return {}
  }
  const service = getManagedDataAccountService()
  const [opencode, devin] = await Promise.all([
    service.listAsync('opencode').catch(() => undefined),
    service.listAsync('devin').catch(() => undefined)
  ])
  return { ...(opencode && { opencode }), ...(devin && { devin }) }
}

export async function readRuntimeAccountsSnapshot(
  services: RuntimeAccountServices,
  dataAccounts: () =>
    | Pick<AccountsSnapshot, 'opencode' | 'devin'>
    | ReturnType<typeof readStreamDataAccountsAsync>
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
        ...(await dataAccounts()),
        claude: await claudeAccounts.listAccountsAsync(),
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
