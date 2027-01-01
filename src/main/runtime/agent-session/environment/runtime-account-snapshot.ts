import { hasAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { beforeDeadline, DEADLINE_PASSED } from '#shared/concurrency/deadline-settle-notifier'
import { getManagedDataAccountService } from '../../../managed-data-accounts/service'
import type { AccountsSnapshot, RuntimeAccountServices } from './runtime-account-services'

export type RuntimeAccountsStreamSnapshot = {
  snapshot: AccountsSnapshot
  generations: readonly [number, number, number]
  usageRevision: number
}

export function readStreamDataAccountsSnapshot(): Pick<
  AccountsSnapshot,
  'opencode' | 'devin' | 'muse'
> {
  const snapshot: Pick<AccountsSnapshot, 'opencode' | 'devin' | 'muse'> = {}
  if (hasAppEnvironment()) {
    const service = getManagedDataAccountService()
    for (const provider of ['opencode', 'devin', 'muse'] as const) {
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
  dataAccounts: () => Pick<AccountsSnapshot, 'opencode' | 'devin' | 'muse'>,
  deadline?: number
): Promise<RuntimeAccountsStreamSnapshot> {
  const { claudeAccounts, codexAccounts, rateLimits } = services
  const inTime = async <T>(source: string, read: Promise<T>): Promise<T> => {
    const value = deadline === undefined ? await read : await beforeDeadline(read, deadline)
    if (value === DEADLINE_PASSED) {
      throw new Error(
        `Reading ${source} took too long. Try again, or restart Orca if this keeps happening.`
      )
    }
    return value
  }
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
        claude: await inTime('Claude accounts', claudeAccounts.listAccountsAsync()),
        codex: await inTime('Codex accounts', codexAccounts.listAccounts())
      }
      const { rateLimits: usage, usageRevision } = await inTime(
        'account usage',
        rateLimits.getStateForAccountStream()
      )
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
