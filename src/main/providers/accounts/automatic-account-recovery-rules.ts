import { normalizeProviderAccountOrder } from '../../../shared/agent-accounts/provider-account-order'
import { decodeAccountCooldownKey } from '../../../shared/agent-accounts/account-cooldown-codec'
import type {
  ClaudeManagedAccount,
  CodexManagedAccount
} from '../../../shared/agent-accounts/managed-account-types'
import {
  overageCarriesTurns,
  rateLimitShowsRoom
} from '../../../shared/agent-usage/rate-limits/rate-limit-spent-windows'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { switchDestinationBlock } from '../../../shared/agent-accounts/switch-destination'
import {
  automaticAccountSwitchAfter,
  readAutomaticAccountSwitchHandledCuts
} from '../../../shared/settings/host-owned-settings'
import { readPausedAccountIds } from '../../../shared/settings/paused-accounts'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import { STALE_THRESHOLD_MS } from '../../rate-limits/service/service-types'
import { MANAGED_ACCOUNT_LANES } from './automatic-switch-adapter'
import type { AccountSwitchSettings } from './automatic-switch-reason'
import { hostSelectionId } from './host-account-mutation-queue'
import { latestAccountReading } from './next-account-resolution'
import { claudeRecoveryLogin } from './next-account-sign-in'
import {
  cooldownMarksFor,
  stopMarksCleared,
  stopMarksFor,
  type RecoveryCooldownSettings
} from './automatic-account-recovery-stop-evidence'

export type { RecoveryCooldownSettings } from './automatic-account-recovery-stop-evidence'
export type RecoveryProvider = 'claude' | 'codex'
export const RECOVERY_PROVIDERS: readonly RecoveryProvider[] = ['claude', 'codex']

export type ManagedAccount = ClaudeManagedAccount | CodexManagedAccount

export type HigherAccounts = {
  currentId: string | null
  higher: readonly ManagedAccount[]
  systemDefault: boolean
}

export type ManagedAccountReading = {
  reading: ProviderRateLimits
  readingAccountId: string | null
  covered: boolean
}

function spentWindowState(
  reading: ProviderRateLimits,
  now: number
): 'blocked' | 'past' | undefined {
  let spent = false
  for (const window of [reading.session, reading.weekly, reading.monthly]) {
    if (!window || window.usedPercent < 100) {
      continue
    }
    spent = true
    if (window.resetsAt === null || !Number.isFinite(window.resetsAt) || window.resetsAt > now) {
      return 'blocked'
    }
  }
  return spent ? 'past' : undefined
}

export function spentWindowResetAt(
  reading: ProviderRateLimits | null,
  now: number
): number | undefined {
  if (!reading || reading.status !== 'ok') {
    return undefined
  }
  let until: number | undefined
  for (const window of [reading.session, reading.weekly, reading.monthly]) {
    if (!window || window.usedPercent < 100) {
      continue
    }
    if (window.resetsAt !== null && Number.isFinite(window.resetsAt) && window.resetsAt > now) {
      until = Math.max(until ?? 0, window.resetsAt)
    }
  }
  return until
}

export function hasSystemDefaultCooldownEvidence(
  provider: RecoveryProvider,
  settings: RecoveryCooldownSettings
): boolean {
  return cooldownMarksFor(provider, null, settings).length > 0
}

export function accountShowsRecovery(
  provider: RecoveryProvider,
  accountId: string | null,
  settings: RecoveryCooldownSettings,
  reading: ProviderRateLimits | null,
  now: number,
  covered = false
): boolean {
  if (!reading || reading.status !== 'ok' || reading.error !== null) {
    return false
  }
  const spent = spentWindowState(reading, now)
  const marks = stopMarksFor(provider, accountId, settings, covered)
  const hasActiveMark = marks.some((mark) => mark.until > now)
  const stopCleared = stopMarksCleared(provider, reading, marks)
  if (now - reading.updatedAt <= STALE_THRESHOLD_MS) {
    if (hasActiveMark) {
      return false
    }
    if (overageCarriesTurns(reading.extraUsage)) {
      return true
    }
    if (!rateLimitShowsRoom(reading) && spent !== 'past') {
      return false
    }
    return stopCleared
  }
  if (spent === 'blocked') {
    return false
  }
  if (spent === 'past') {
    return !hasActiveMark && stopCleared
  }
  return marks.length > 0 && marks.every((mark) => mark.until <= now) && stopCleared
}

export async function managedAccountReadingWithSlot(
  provider: RecoveryProvider,
  account: ManagedAccount,
  observations: ReturnType<RateLimitService['cachedAccountUsage']> | undefined,
  launchEnv: NodeJS.ProcessEnv
): Promise<ManagedAccountReading | null> {
  if (provider === 'codex') {
    const reading = latestAccountReading(observations, account.id)
    return reading ? { reading, readingAccountId: account.id, covered: false } : null
  }
  const router = getClaudeProfileRouter()
  const login = router
    ? await claudeRecoveryLogin(router, launchEnv)(account as ClaudeManagedAccount)
    : null
  if (!login) {
    return null
  }
  const readingAccountId = login.covered ? null : account.id
  const reading = latestAccountReading(observations, readingAccountId)
  return reading ? { reading, readingAccountId, covered: login.covered } : null
}

export function hasSystemDefaultRecoveryAuthority(
  provider: RecoveryProvider,
  settings: AccountSwitchSettings
): boolean {
  return (
    hasSystemDefaultCooldownEvidence(provider, settings) &&
    readAutomaticAccountSwitchHandledCuts(settings, provider).size > 0
  )
}

export function higherAccounts(
  provider: RecoveryProvider,
  settings: AccountSwitchSettings,
  now = Date.now()
): HigherAccounts | null {
  if (settings.automaticAccountSwitching !== true) {
    return null
  }
  const currentId = hostSelectionId(provider, settings)
  const roster = MANAGED_ACCOUNT_LANES[provider].accounts(settings) ?? []
  const ordered = normalizeProviderAccountOrder(roster, settings.providerAccountOrder?.[provider])
  const paused = readPausedAccountIds(settings, provider)
  const floor = automaticAccountSwitchAfter(settings, provider)
  const recoveredAfterFloor = (account: ManagedAccount): boolean => {
    if (floor <= 0) {
      return true
    }
    const covered =
      provider === 'claude' && Boolean(getClaudeProfileRouter()?.coveredBySystemDefault(account.id))
    return stopMarksFor(provider, account.id, settings, covered).some((mark) => mark.until > floor)
  }
  const eligible = (account: ManagedAccount) => {
    if (switchDestinationBlock(account, paused)) {
      return false
    }
    return !(
      account.signedOutAt !== undefined && account.lastAuthenticatedAt <= account.signedOutAt
    )
  }
  if (currentId === null) {
    const higher = ordered.filter(eligible).filter(recoveredAfterFloor)
    return higher.length ? { currentId: null, higher, systemDefault: false } : null
  }
  const index = ordered.findIndex((account) => account.id === currentId)
  if (index === -1) {
    return null
  }
  const higher = ordered.slice(0, index).filter(eligible).filter(recoveredAfterFloor)
  const currentCooling = cooldownMarksFor(provider, currentId, settings).some(
    (until) => until > now
  )
  const systemDefault = currentCooling || hasSystemDefaultRecoveryAuthority(provider, settings)
  if (!higher.length && !systemDefault) {
    return null
  }
  return { currentId, higher, systemDefault }
}

export function nextRecoveryCheckAt(
  provider: RecoveryProvider,
  settings: AccountSwitchSettings,
  observations: ReturnType<RateLimitService['cachedAccountUsage']> | undefined,
  now: number
): number | null {
  const state = higherAccounts(provider, settings, now)
  if (!state) {
    return null
  }
  let earliest: number | undefined
  const consider = (at: number | undefined) => {
    if (
      at !== undefined &&
      Number.isFinite(at) &&
      at > now &&
      (earliest === undefined || at < earliest)
    ) {
      earliest = at
    }
  }
  const candidateIds = new Set(state.higher.map((account) => account.id))
  const router = provider === 'claude' ? getClaudeProfileRouter() : undefined
  const hasCoveredCandidate = state.higher.some((account) =>
    Boolean(router?.coveredBySystemDefault(account.id))
  )
  for (const map of [
    settings.accountCooldowns?.[provider],
    settings.accountFallbackCooldowns?.[provider]
  ]) {
    for (const [key, until] of Object.entries(map ?? {})) {
      const decoded = decodeAccountCooldownKey(provider, key)
      if (!decoded) {
        continue
      }
      const relevant =
        decoded.payer.kind === 'system'
          ? state.systemDefault || hasCoveredCandidate
          : decoded.payer.kind === 'managed' && candidateIds.has(decoded.payer.id)
      if (relevant) {
        consider(until)
      }
    }
  }
  for (const account of state.higher) {
    const readingAccountId = router?.coveredBySystemDefault(account.id) ? null : account.id
    consider(spentWindowResetAt(latestAccountReading(observations, readingAccountId), now))
  }
  if (state.systemDefault) {
    consider(spentWindowResetAt(latestAccountReading(observations, null), now))
  }
  return earliest ?? null
}
