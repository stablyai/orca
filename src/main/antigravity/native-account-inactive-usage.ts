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

export type InactiveAntigravityCandidatesSnapshot = {
  activeAccountId: string | null
  selectedAccountId: string | null
  hasActiveLogin: boolean
  accounts: {
    id: string
    email: string | null
    credentials: string
    storedReadingUpdatedAt: number | null
  }[]
}

export type InactiveAntigravityUsageRecordInput = {
  accountId: string
  originalCredentials: string
  refreshedCredentials?: string | null
  limits?: ProviderRateLimits | null
  now?: number
}

const EMPTY: InactiveAntigravityCandidatesSnapshot = {
  activeAccountId: null,
  selectedAccountId: null,
  hasActiveLogin: false,
  accounts: []
}

/** Reads saved accounts and active login without prompting so inactive accounts can be probed. */
export async function readInactiveAntigravityAccounts(
  deps: AntigravityUsageReadDeps,
  target: RateLimitRuntimeTarget,
  signal?: AbortSignal
): Promise<InactiveAntigravityCandidatesSnapshot> {
  const vault = signal?.aborted ? null : await deps.store.read()
  if (!vault || signal?.aborted) {
    return EMPTY
  }
  const { login, activeAccountId } = await resolvePromptFreeLogin(deps, vault, false, signal)
  return {
    activeAccountId,
    selectedAccountId: vault.selectedAccountId,
    hasActiveLogin: login !== null,
    accounts: vault.accounts.map((a) => ({
      id: a.id,
      email: a.email,
      credentials: a.credentials,
      storedReadingUpdatedAt: storedAntigravityReading(a, target)?.updatedAt ?? null
    }))
  }
}

/** Persists a batch of inactive readings and CAS-writes refreshed tokens in one vault transaction. */
export async function recordInactiveAntigravityUsageReadings(
  deps: AntigravityUsageReadDeps,
  target: RateLimitRuntimeTarget,
  inputs: readonly InactiveAntigravityUsageRecordInput[]
): Promise<AntigravityAccountUsage[] | null> {
  if (inputs.length === 0) {
    return null
  }
  const runWrite = deps.withVaultWrite ?? ((op: () => Promise<AntigravityAccountVault>) => op())
  let activeAccountId: string | null = null
  const vault = await runWrite(async () => {
    const latest = await deps.store.read()
    const resolved = await resolvePromptFreeLogin(deps, latest, false)
    activeAccountId = resolved.activeAccountId
    const effectiveActiveId =
      resolved.activeAccountId ?? (resolved.login !== null ? latest.selectedAccountId : null)
    const accountsById = new Map(latest.accounts.map((entry) => [entry.id, entry]))
    let mutated = false
    for (const input of inputs) {
      const saved = accountsById.get(input.accountId)
      if (!saved || saved.credentials !== input.originalCredentials) {
        continue
      }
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
        effectiveActiveId !== input.accountId
      ) {
        try {
          const orig = deps.parseCredential(input.originalCredentials)
          const fresh = deps.parseCredential(input.refreshedCredentials)
          if (
            orig.refreshToken &&
            fresh.refreshToken === orig.refreshToken &&
            fresh.authMethod === orig.authMethod
          ) {
            saved.credentials = input.refreshedCredentials
            saved.updatedAt = input.now ?? Date.now()
            mutated = true
          }
        } catch {
          // Drop malformed refreshed tokens rather than corrupting the vault.
        }
      }
    }
    if (mutated) {
      await deps.store.write(latest)
    }
    return latest
  })
  return buildAntigravityAccountUsageList(vault, target, activeAccountId)
}
