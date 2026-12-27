import { describe, expect, it } from 'vitest'
import type {
  ProviderRateLimits,
  RateLimitBucket
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { agyCooldownKey, type AgyQuotaGroup } from '../../antigravity/accounts/agy-quota-group'
import type { StoredAntigravityAccount } from '../../antigravity/accounts/native-account-store'
import { switchTargetHold } from '../../runtime/agent-session/installation/switch-target-hold'
import { createAntigravityAutomaticTerminalAdapter } from '../../runtime/session-lifecycle/projection/automatic-terminal-adapters'
import { offHostLimitRecorder } from '../../runtime/terminal/recovery/terminal-usage-limit-cooldown'
import type { AccountSwitchSettings } from './automatic-account-switch'
import { resolveAgySwitchCandidate } from './automatic-antigravity-quota-cuts'

const NOW = 1_800_000_000_000
const MINUTE = 60_000
const STALE_MS = 30 * MINUTE
const RESET = NOW + 48 * 60 * MINUTE
const REFUSED = NOW - 20 * MINUTE
const TARGET = { runtime: 'host', wslDistro: null } as const
const GEMINI = { 'gemini-5h': 0, 'gemini-weekly': 64 }
const EVERY = { ...GEMINI, '3p-5h': 10, '3p-weekly': 89 }

const bucket = ([id, usedPercent]: [string, number]): RateLimitBucket => ({
  id,
  name: id,
  usedPercent,
  windowMinutes: id.endsWith('5h') ? 300 : 10_080,
  resetsAt: RESET,
  resetDescription: null
})

const reading = (
  used: Record<string, number>,
  updatedAt = NOW - MINUTE,
  error: string | null = null
): ProviderRateLimits => ({
  provider: 'antigravity',
  session: null,
  weekly: null,
  buckets: Object.entries(used).map(bucket),
  updatedAt,
  error,
  status: 'ok'
})

const marks = (group: AgyQuotaGroup, refusedAt?: number): Partial<AccountSwitchSettings> => {
  const key = agyCooldownKey('a', group)
  return {
    accountCooldowns: { antigravity: { [key]: RESET } },
    ...(refusedAt && { accountCooldownRefusedAt: { antigravity: { [key]: refusedAt } } })
  }
}

/** Whether the picker, the chat hold and the terminal check each let work move to account a. */
function freeFor(
  settings: Partial<AccountSwitchSettings>,
  rateLimits: ProviderRateLimits,
  group: AgyQuotaGroup = 'gemini'
) {
  const account: StoredAntigravityAccount = {
    id: 'a',
    email: 'a@example.invalid',
    subject: 'a',
    credentials: 'a',
    authMethod: 'consumer',
    createdAt: 0,
    updatedAt: 0,
    usage: [{ target: TARGET, rateLimits, source: 'active' }]
  }
  const cached = () => [{ accountId: 'a', email: account.email, active: false, rateLimits }]
  const picked = resolveAgySwitchCandidate([{ account }], settings, group, TARGET, NOW, STALE_MS)
  const hold = switchTargetHold(
    'antigravity',
    () => settings,
    () => ({
      cachedAccountUsage: () => new Map(),
      cachedAntigravityAccounts: cached,
      cachedUsageRevision: () => 1
    })
  )
  const terminal = createAntigravityAutomaticTerminalAdapter(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: isAccountSpent reads only the store.
    { store: () => ({ getSettings: () => settings }) } as never,
    cached
  )
  return [
    picked !== undefined && 'candidate' in picked,
    hold('a', group, NOW) === undefined,
    !terminal.isAccountSpent!('a', settings.accountCooldowns?.antigravity, NOW, group)
  ]
}

const FREE = [true, true, true]
const HELD = [false, false, false]

// A reading older than the refusal would bounce work between spent accounts.
describe('Antigravity cooldown recovery', () => {
  it.each<[string, AgyQuotaGroup, number, ProviderRateLimits]>([
    ['ten minutes after the refusal', 'gemini', NOW - 10 * MINUTE, reading(GEMINI, NOW)],
    ['thirty minutes old', 'gemini', NOW - 40 * MINUTE, reading(GEMINI, NOW - STALE_MS)],
    ['with room in both groups', 'all', REFUSED, reading(EVERY)]
  ])('frees the account for a reading %s', (_, group, refusedAt, rateLimits) => {
    expect(freeFor(marks(group, refusedAt), rateLimits, group)).toEqual(FREE)
  })

  it.each<[string, AgyQuotaGroup, number | undefined, ProviderRateLimits]>([
    ['taken before the refusal', 'gemini', NOW - 5 * MINUTE, reading(GEMINI, NOW - 25 * MINUTE)],
    ['nine minutes after the refusal', 'gemini', NOW - 9 * MINUTE, reading(GEMINI, NOW)],
    ['over thirty minutes old', 'gemini', NOW - 60 * MINUTE, reading(GEMINI, NOW - 31 * MINUTE)],
    ['from the future', 'gemini', REFUSED, reading(GEMINI, NOW + 1)],
    ['with an error', 'gemini', REFUSED, reading(GEMINI, NOW, 'failed')],
    ['with a spent 5-hour window', 'gemini', REFUSED, reading({ ...GEMINI, 'gemini-5h': 100 })],
    ['with a nearly spent week', 'gemini', REFUSED, reading({ ...GEMINI, 'gemini-weekly': 90 })],
    ['with an additional nearly spent bucket', 'gemini', REFUSED, reading({ ...GEMINI, 'gemini-daily': 95 })],
    ['of one window', 'gemini', REFUSED, reading({ 'gemini-weekly': 0 })],
    ['of Gemini only, for an all mark', 'all', REFUSED, reading(GEMINI)],
    ['with no saved refusal time', 'gemini', undefined, reading(GEMINI)]
  ])('holds the account for a reading %s', (_, group, refusedAt, rateLimits) => {
    expect(freeFor(marks(group, refusedAt), rateLimits)).toEqual(HELD)
  })

  it('holds the account again after a second refusal with the same reset', () => {
    let settings = marks('gemini', REFUSED)
    const rateLimits = reading(GEMINI)
    expect(freeFor(settings, rateLimits)).toEqual(FREE)
    offHostLimitRecorder(
      () => ({
        getSettings: () => settings,
        updateSettings: (patch) => (settings = { ...settings, ...patch })
      }),
      'antigravity'
    )('a', RESET, NOW, 'gemini', { resetsAt: RESET }, NOW)
    expect(settings.accountCooldowns).toEqual({ antigravity: { 'v1:m:a:a.gemini': RESET } })
    expect(freeFor(settings, rateLimits)).toEqual(HELD)
  })
})
