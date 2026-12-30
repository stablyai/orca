import { recordAgyAccountResult as countAgy } from '../../telemetry/agy-account-result'
import { ANTIGRAVITY_CLI_LOGIN_ID } from '#shared/agent-accounts/antigravity/antigravity-cli-login'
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
    /** Later than this agy could renew its token, so the read no longer starts. */
    readBefore?: number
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

// agy renews a token with under five minutes left; the rest is for the read itself.
const CLI_LOGIN_MIN_TOKEN_LEFT_MS = 10 * 60_000

/** The computer's own login beside the account in use, unless a saved account already shows its usage,
 *  or reading it could raise a keychain question or make agy renew it. */
async function unsavedCliLogin(
  deps: AntigravityUsageReadDeps,
  vault: AntigravityAccountVault,
  signal?: AbortSignal
): Promise<InactiveAntigravityCandidatesSnapshot['accounts']> {
  const none = { ...vault, selectedAccountId: null }
  const { login } = await resolvePromptFreeLogin(deps, none, false, signal)
  const credential =
    login?.kind === 'keychain' ? deps.logins.heldLogin(login.fingerprint) : login?.credential
  if (!login || !credential || login.accountId !== null) {
    return []
  }
  const readBefore = (credential.accessTokenExpiresAt ?? 0) - CLI_LOGIN_MIN_TOKEN_LEFT_MS
  return Date.now() < readBefore
    ? [
        {
          id: ANTIGRAVITY_CLI_LOGIN_ID,
          email: login.email,
          credentials: credential.contents,
          storedReadingUpdatedAt: null,
          readBefore
        }
      ]
    : []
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
  const cliLogin =
    deps.privateUserData && vault.selectedAccountId
      ? await unsavedCliLogin(deps, vault, signal)
      : []
  return {
    activeAccountId,
    selectedAccountId: vault.selectedAccountId,
    hasActiveLogin: login !== null,
    accounts: [
      // First, so other accounts' reads can't use up its token's time.
      ...cliLogin,
      ...vault.accounts.map((a) => {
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
    ]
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
