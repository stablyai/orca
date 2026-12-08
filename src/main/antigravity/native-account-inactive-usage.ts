import type {
  AntigravityAccountUsage,
  ProviderRateLimits,
  RateLimitRuntimeTarget
} from '../../shared/agent-usage/rate-limits/rate-limit-types'
import type { AntigravityAccountVault } from './native-account-store'
import {
  resolvePromptFreeLogin,
  type AntigravityUsageReadDeps
} from './native-account-usage-reading'
import {
  buildAntigravityAccountUsageList,
  storedAntigravityReading,
  withStoredAntigravityReading
} from './native-account-usage-schema'

export type InactiveAntigravityAccountCandidate = {
  id: string
  email: string | null
  credentials: string
  storedReadingUpdatedAt: number | null
}

export type InactiveAntigravityCandidatesSnapshot = {
  activeAccountId: string | null
  selectedAccountId: string | null
  hasActiveLogin: boolean
  accounts: InactiveAntigravityAccountCandidate[]
}

/** Reads saved accounts and active login without prompting so inactive accounts can be probed. */
export async function readInactiveAntigravityAccounts(
  deps: AntigravityUsageReadDeps,
  target: RateLimitRuntimeTarget,
  signal?: AbortSignal
): Promise<InactiveAntigravityCandidatesSnapshot> {
  if (signal?.aborted) {
    return { activeAccountId: null, selectedAccountId: null, hasActiveLogin: false, accounts: [] }
  }
  const vault = await deps.store.read()
  if (signal?.aborted) {
    return { activeAccountId: null, selectedAccountId: null, hasActiveLogin: false, accounts: [] }
  }
  const { login, activeAccountId } = await resolvePromptFreeLogin(deps, vault, false, signal)
  return {
    activeAccountId,
    selectedAccountId: vault.selectedAccountId,
    hasActiveLogin: login !== null,
    accounts: vault.accounts.map((account) => ({
      id: account.id,
      email: account.email,
      credentials: account.credentials,
      storedReadingUpdatedAt: storedAntigravityReading(account, target)?.updatedAt ?? null
    }))
  }
}

export type InactiveAntigravityUsageRecordInput = {
  accountId: string
  originalCredentials: string
  refreshedCredentials?: string | null
  limits?: ProviderRateLimits | null
  now?: number
}

/** Persists an inactive account's usage reading and CAS-writes a refreshed token while still inactive. */
export async function recordInactiveAntigravityUsageReading(
  deps: AntigravityUsageReadDeps,
  target: RateLimitRuntimeTarget,
  input: InactiveAntigravityUsageRecordInput,
  signal?: AbortSignal
): Promise<AntigravityAccountUsage[] | null> {
  if (signal?.aborted) {
    return null
  }
  const runWrite = deps.withVaultWrite ?? ((op: () => Promise<AntigravityAccountVault>) => op())
  let activeAccountId: string | null = null
  const vault = await runWrite(async () => {
    const latest = await deps.store.read()
    const resolved = await resolvePromptFreeLogin(deps, latest, false, signal)
    activeAccountId = resolved.activeAccountId
    if (signal?.aborted) {
      return latest
    }
    const saved = latest.accounts.find((entry) => entry.id === input.accountId)
    if (!saved || saved.credentials !== input.originalCredentials) {
      return latest
    }
    let mutated = false
    if (input.limits?.status === 'ok') {
      const existing = storedAntigravityReading(saved, target)
      if (!existing || existing.updatedAt < input.limits.updatedAt) {
        delete saved.signedOutAt
        saved.usage = withStoredAntigravityReading(saved, target, {
          ...input.limits,
          usageMetadata: {
            ...input.limits.usageMetadata,
            account: { id: saved.id, email: saved.email }
          }
        })
        mutated = true
      }
    }
    if (
      input.refreshedCredentials &&
      input.refreshedCredentials !== input.originalCredentials &&
      activeAccountId !== input.accountId
    ) {
      try {
        const original = deps.parseCredential(input.originalCredentials)
        const refreshed = deps.parseCredential(input.refreshedCredentials)
        if (
          original.refreshToken !== null &&
          refreshed.refreshToken === original.refreshToken &&
          refreshed.authMethod === original.authMethod
        ) {
          saved.credentials = input.refreshedCredentials
          saved.updatedAt = input.now ?? Date.now()
          mutated = true
        }
      } catch {
        // Drop malformed refreshed tokens rather than corrupting the vault.
      }
    }
    if (mutated) {
      await deps.store.write(latest)
    }
    return latest
  })
  return signal?.aborted ? null : buildAntigravityAccountUsageList(vault, target, activeAccountId)
}
