import type {
  RateLimitRuntimeTarget,
  RateLimitWindow
} from '../../shared/agent-usage/rate-limits/rate-limit-types'
import { savedAntigravityAccountIdFromBillingId } from './agy-usage-limit-accounts'
import type { AntigravityAccountVault, StoredAntigravityAccount } from './native-account-store'
import { storedAntigravityReading } from './native-account-usage-schema'
import { AntigravityKeychainAccessError } from './native-macos-credentials'

export const ANTIGRAVITY_AUTO_SWITCH_COOLDOWN_MS = 30_000

const HOST_USAGE_TARGET: RateLimitRuntimeTarget = { runtime: 'host', wslDistro: null }

function effectiveWindowUsedPercent(window: RateLimitWindow, now: number): number {
  if (window.resetsAt !== null && window.resetsAt <= now) {
    return 0
  }
  return window.usedPercent
}

function cachedHostUsageScore(
  account: StoredAntigravityAccount,
  now: number
): { exhausted: boolean; hasCachedHeadroom: boolean; maxUsedPercent: number } {
  const limits = storedAntigravityReading(account, HOST_USAGE_TARGET)
  if (!limits || limits.status !== 'ok') {
    return { exhausted: false, hasCachedHeadroom: false, maxUsedPercent: 100 }
  }
  const windows: readonly RateLimitWindow[] =
    limits.buckets && limits.buckets.length > 0
      ? limits.buckets
      : [limits.session, limits.weekly].filter(
          (window): window is RateLimitWindow => window !== null
        )
  if (windows.length === 0) {
    return { exhausted: false, hasCachedHeadroom: false, maxUsedPercent: 100 }
  }
  const effective = windows.map((window) => effectiveWindowUsedPercent(window, now))
  const maxUsedPercent = Math.max(...effective)
  return {
    exhausted: maxUsedPercent >= 100,
    hasCachedHeadroom: true,
    maxUsedPercent
  }
}

/** Picks the best saved Antigravity account to fail over to, reading only Orca's vault snapshot. */
export function pickAntigravityAutoSwitchCandidate(
  vault: Pick<AntigravityAccountVault, 'accounts' | 'selectedAccountId'>,
  options: {
    limitedAccountId: string
    knownLimitedAccountIds: ReadonlySet<string>
    now: number
  }
): StoredAntigravityAccount | null {
  const candidates: {
    account: StoredAntigravityAccount
    hasCachedHeadroom: boolean
    maxUsedPercent: number
    index: number
  }[] = []
  for (let index = 0; index < vault.accounts.length; index += 1) {
    const account = vault.accounts[index]
    if (
      account.id === options.limitedAccountId ||
      account.id === vault.selectedAccountId ||
      options.knownLimitedAccountIds.has(account.id)
    ) {
      continue
    }
    const score = cachedHostUsageScore(account, options.now)
    if (score.exhausted) {
      continue
    }
    candidates.push({
      account,
      hasCachedHeadroom: score.hasCachedHeadroom,
      maxUsedPercent: score.maxUsedPercent,
      index
    })
  }
  candidates.sort((left, right) => {
    if (left.hasCachedHeadroom !== right.hasCachedHeadroom) {
      return left.hasCachedHeadroom ? -1 : 1
    }
    if (left.maxUsedPercent !== right.maxUsedPercent) {
      return left.maxUsedPercent - right.maxUsedPercent
    }
    return left.index - right.index
  })
  return candidates[0]?.account ?? null
}

export type AntigravityUsageLimitAutoSwitcherDeps = {
  isEnabled: () => boolean
  signInRunning: () => boolean
  currentTarget: () => string | null
  readVault: () => Promise<Pick<AntigravityAccountVault, 'accounts' | 'selectedAccountId'> | null>
  selectAccount: (accountId: string) => Promise<void>
  cooldownMs?: number
  logger?: { warn(message: string, meta?: Record<string, unknown>): void }
}

export type AntigravityAutoSwitchRequest = {
  limitedAccountId: string
  knownLimitedAccountIds: ReadonlySet<string>
  now: number
}

/** Switches Orca's selected host Antigravity account once when the active saved account hits a
 *  usage limit, guarding against concurrent sign-ins, rapid ping-ponging, and repeated keychain prompts. */
export function createAntigravityUsageLimitAutoSwitcher(
  deps: AntigravityUsageLimitAutoSwitcherDeps
): {
  maybeSwitch: (request: AntigravityAutoSwitchRequest) => Promise<boolean>
  resetKeychainBlock: () => void
} {
  const cooldownMs = deps.cooldownMs ?? ANTIGRAVITY_AUTO_SWITCH_COOLDOWN_MS
  let inFlight: Promise<boolean> | null = null
  let lastAttemptAt = -Infinity
  let keychainBlockedForTarget: string | null = null

  return {
    resetKeychainBlock(): void {
      keychainBlockedForTarget = null
    },
    async maybeSwitch(request: AntigravityAutoSwitchRequest): Promise<boolean> {
      if (!deps.isEnabled()) {
        keychainBlockedForTarget = null
        return false
      }
      const limitedSavedId = savedAntigravityAccountIdFromBillingId(request.limitedAccountId)
      if (!limitedSavedId) {
        return false
      }
      const currentTarget = deps.currentTarget()
      if (currentTarget === null || currentTarget !== limitedSavedId) {
        if (currentTarget !== null && currentTarget !== keychainBlockedForTarget) {
          keychainBlockedForTarget = null
        }
        return false
      }
      if (
        keychainBlockedForTarget === limitedSavedId ||
        deps.signInRunning() ||
        inFlight !== null ||
        request.now - lastAttemptAt < cooldownMs
      ) {
        return false
      }
      const knownSavedLimitedIds = new Set<string>([limitedSavedId])
      for (const id of request.knownLimitedAccountIds) {
        const savedId = savedAntigravityAccountIdFromBillingId(id)
        if (savedId) {
          knownSavedLimitedIds.add(savedId)
        }
      }
      const attempt = (async (): Promise<boolean> => {
        const vault = await deps.readVault().catch(() => null)
        if (
          !deps.isEnabled() ||
          !vault ||
          vault.selectedAccountId !== limitedSavedId ||
          deps.currentTarget() !== limitedSavedId ||
          deps.signInRunning()
        ) {
          return false
        }
        const candidate = pickAntigravityAutoSwitchCandidate(vault, {
          limitedAccountId: limitedSavedId,
          knownLimitedAccountIds: knownSavedLimitedIds,
          now: request.now
        })
        if (!candidate) {
          return false
        }
        lastAttemptAt = request.now
        try {
          await deps.selectAccount(candidate.id)
          keychainBlockedForTarget = null
          return true
        } catch (error: unknown) {
          if (error instanceof AntigravityKeychainAccessError) {
            keychainBlockedForTarget = limitedSavedId
          }
          deps.logger?.warn('antigravity auto-switch on usage limit failed', {
            scope: 'usage-limit-continue',
            fromAccountId: limitedSavedId,
            toAccountId: candidate.id,
            error
          })
          return false
        }
      })().finally(() => {
        inFlight = null
      })
      inFlight = attempt
      return attempt
    }
  }
}
