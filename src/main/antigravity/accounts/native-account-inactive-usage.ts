import { recordAgyAccountResult as countAgy } from '../../telemetry/agy-account-result'
import { readingNeedsSignIn } from '#shared/agent-usage/rate-limits/usage-sign-out'
import { AGY_HOST_SELECTION } from './agy-account-selection'
import {
  profileUsageRead,
  confirmProfileUsage,
  type ProfileUsageRead
} from './native-account-profile'
import type {
  AntigravityAccountUsage,
  ProviderRateLimits,
  RateLimitRuntimeTarget
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { resolveStoredAntigravityEmail } from '../credentials/native-credential-codec'
import type { AntigravityAccountVault, StoredAntigravityAccount } from './native-account-store'
import {
  hasSavedAntigravityAccounts,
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
    profile?: ProfileUsageRead
    credentials: string
    storedReadingUpdatedAt: number | null
    storedReading?: ProviderRateLimits | null
  }[]
}

export type InactiveAntigravityUsageRecordInput = {
  accountId: string
  originalCredentials: string
  profile?: ProfileUsageRead
  refreshedCredentials?: string | null
  limits?: ProviderRateLimits | null
  onActive?: () => void
  selectedAtRead?: boolean
  now?: number
}

export async function readInactiveAntigravityAccounts(
  deps: AntigravityUsageReadDeps,
  target: RateLimitRuntimeTarget,
  signal?: AbortSignal
): Promise<InactiveAntigravityCandidatesSnapshot> {
  const vault = signal?.aborted ? null : await deps.store.read()
  if (!vault || signal?.aborted) {
    return { activeAccountId: null, selectedAccountId: null, hasActiveLogin: false, accounts: [] }
  }
  deps.savedAccounts.loaded = hasSavedAntigravityAccounts(vault)
  if (!deps.savedAccounts.loaded) {
    return { activeAccountId: null, selectedAccountId: null, hasActiveLogin: false, accounts: [] }
  }
  const { login, activeAccountId } = await resolvePromptFreeLogin(deps, vault, false, signal)
  return {
    activeAccountId,
    selectedAccountId: vault.selectedAccountId,
    hasActiveLogin: login !== null,
    accounts: vault.accounts.map((a) => {
      const storedReading = storedAntigravityReading(a, target)
      return {
        id: a.id,
        email: a.email,
        ...(deps.privateUserData && {
          profile: profileUsageRead(deps.privateUserData, a, activeAccountId)
        }),
        credentials: a.credentials,
        storedReadingUpdatedAt: storedReading?.updatedAt ?? null,
        storedReading
      }
    })
  }
}

function validRenewal(
  deps: AntigravityUsageReadDeps,
  latest: AntigravityAccountVault,
  saved: StoredAntigravityAccount,
  credentials: string
) {
  try {
    const fresh = deps.parseCredential(credentials)
    const owner = deps.resolveLogin(latest.accounts, fresh)
    // agy can strip both identity fields when renewing the only login in the private home.
    const sameAccount =
      owner.status === 'none'
        ? !fresh.identity && !fresh.credentialEmail
        : owner.status === 'match'
          ? owner.account === saved
          : owner.matches.includes(saved)
    return fresh.refreshToken && fresh.authMethod === saved.authMethod && sameAccount
  } catch {
    return false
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
    const profile = inputs[0]?.profile
    const resolved = profile
      ? { activeAccountId: latest.selectedAccountId ?? profile.activeAccountId, login: null }
      : await resolvePromptFreeLogin(deps, latest, false)
    activeAccountId = resolved.activeAccountId
    const effectiveActiveId =
      activeAccountId ?? (resolved.login !== null ? latest.selectedAccountId : null)
    const accountsById = new Map(latest.accounts.map((entry) => [entry.id, entry]))
    let mutated = false
    for (const input of inputs) {
      const saved = accountsById.get(input.accountId)
      if (
        !saved ||
        saved.credentials !== input.originalCredentials ||
        (input.profile && input.profile.row.id !== saved.id)
      ) {
        continue
      }
      const { profile: read, refreshedCredentials: fresh, accountId } = input
      const renew =
        fresh &&
        fresh !== input.originalCredentials &&
        (read ||
          (effectiveActiveId !== accountId &&
            (latest.selectedAccountId !== accountId || input.selectedAtRead))) &&
        validRenewal(deps, latest, saved, fresh)
      if (
        read &&
        read.folder !== undefined &&
        !(await confirmProfileUsage(read, renew ? fresh : null).catch(() => false))
      ) {
        countAgy('stale_choice')
        continue
      }
      const emailAtRead = saved.email
      if (renew) {
        saved.email = resolveStoredAntigravityEmail(saved)
        saved.credentials = fresh
        mutated = true
      }
      if (
        read &&
        (read.revision !== AGY_HOST_SELECTION.selectionRevision() ||
          (input.onActive && latest.selectedAccountId !== accountId))
      ) {
        continue
      }
      input.onActive?.()
      if (input.onActive && input.limits && readingNeedsSignIn(input.limits)) {
        if (read) {
          countAgy('renewal')
        }
        saved.signedOutAt = input.limits.updatedAt
        mutated = true
      }
      if (input.limits?.status === 'ok') {
        const existing = storedAntigravityReading(saved, target)
        if (!existing || existing.updatedAt < input.limits.updatedAt) {
          delete saved.signedOutAt
          saved.usage = withStoredAntigravityReading(
            saved,
            target,
            {
              ...input.limits,
              usageMetadata: {
                ...input.limits.usageMetadata,
                account: { id: saved.id, email: read ? saved.email : emailAtRead }
              }
            },
            read ? 'active' : 'inactive'
          )
          mutated = true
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
