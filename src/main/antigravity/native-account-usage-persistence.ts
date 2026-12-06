import type {
  AntigravityAccountUsage,
  ProviderRateLimits,
  RateLimitRuntimeTarget
} from '../../shared/agent-usage/rate-limits/rate-limit-types'
import { syncRefreshedAntigravityUsageProbeToken } from './antigravity-isolated-profile'
import type { AntigravityAccountStore, AntigravityAccountVault } from './native-account-store'
import type { AntigravityNativeCredential } from './native-credential-codec'
import {
  buildAntigravityAccountUsageList,
  storedAntigravityReading,
  withStoredAntigravityReading
} from './native-account-usage-schema'

type PersistDeps = {
  store: AntigravityAccountStore
  parseCredential: (raw: string) => AntigravityNativeCredential
  withVaultWrite?: <T>(op: () => Promise<T>) => Promise<T>
  syncRefreshedCredential?: (accountId: string, contents: string) => Promise<boolean>
}

export async function persistAntigravityUsageReading(
  deps: PersistDeps,
  vault: AntigravityAccountVault,
  target: RateLimitRuntimeTarget,
  limits: ProviderRateLimits,
  account: { id: string | null; email: string | null } | null,
  isolatedProbeAccount?: { accountId: string; usageHomePath: string | null } | null
): Promise<AntigravityAccountVault> {
  if (
    target.runtime === 'host' &&
    limits.status === 'ok' &&
    isolatedProbeAccount?.usageHomePath &&
    deps.syncRefreshedCredential
  ) {
    const probed = vault.accounts.find((entry) => entry.id === isolatedProbeAccount.accountId)
    if (probed) {
      await syncRefreshedAntigravityUsageProbeToken({
        usageHomePath: isolatedProbeAccount.usageHomePath,
        account: probed,
        parseCredential: deps.parseCredential,
        syncRefreshedCredential: (id, contents) =>
          deps.syncRefreshedCredential!(id, contents).then(() => undefined)
      }).catch(() => undefined)
    }
  }
  if (!account?.id || limits.status !== 'ok') {
    return vault
  }
  const accountId = account.id
  const stampedAccount = account
  const runWrite = deps.withVaultWrite ?? ((op: () => Promise<AntigravityAccountVault>) => op())
  return runWrite(async () => {
    const latest = await deps.store.read()
    const saved = latest.accounts.find((entry) => entry.id === accountId)
    if (saved) {
      saved.usage = withStoredAntigravityReading(saved, target, {
        ...limits,
        usageMetadata: { ...limits.usageMetadata, account: stampedAccount }
      })
      await deps.store.write(latest)
    }
    return latest
  })
}

export async function seedAntigravityCachedUsageWithActive(
  deps: PersistDeps,
  target: RateLimitRuntimeTarget,
  accountId: string,
  limits: ProviderRateLimits,
  resolveActiveId: (vault: AntigravityAccountVault) => Promise<string | null>
): Promise<AntigravityAccountUsage[]> {
  const runWrite = deps.withVaultWrite ?? ((op: () => Promise<AntigravityAccountVault>) => op())
  const vault = await runWrite(async () => {
    const latest = await deps.store.read()
    if (limits.status === 'ok') {
      const saved = latest.accounts.find((entry) => entry.id === accountId)
      const existing = saved ? storedAntigravityReading(saved, target) : null
      if (saved && (!existing || existing.updatedAt < limits.updatedAt)) {
        saved.usage = withStoredAntigravityReading(saved, target, {
          ...limits,
          usageMetadata: {
            ...limits.usageMetadata,
            account: { id: saved.id, email: saved.email }
          }
        })
        await deps.store.write(latest)
      }
    }
    return latest
  })
  return buildAntigravityAccountUsageList(vault, target, await resolveActiveId(vault))
}
