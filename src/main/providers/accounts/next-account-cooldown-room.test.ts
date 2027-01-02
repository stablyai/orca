import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import * as codec from '#shared/agent-accounts/account-cooldown-codec'
import { indexAccountUsageObservations } from '#shared/agent-usage/rate-limits/account-usage-observations'
import type * as fallbackCooldowns from '#shared/settings/account-fallback-cooldowns'
import { automaticAccountSwitchAttemptSchema } from '#shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
import { makeCodexAccounts, makeReading } from './automatic-switch.test-fixture'
import { resolveNextHostAccount } from './next-account-resolution'

// Renewal is switched off, so the report has to notice a stale mark by itself.
vi.mock('#shared/settings/account-fallback-cooldowns', async (original) => ({
  ...(await original<typeof fallbackCooldowns>()),
  effectiveProviderCooldowns: (s: { accountCooldowns?: { codex?: object } }) =>
    s.accountCooldowns?.codex
}))

const NOW = 1_800_000_000_000
const HOUR = 60 * 60_000
const DAY = 24 * HOUR
const root = mkdtempSync(join(tmpdir(), 'orca-cooldown-room-'))
afterEach(() => rmSync(root, { recursive: true, force: true }))

const skip = { outcome: 'skipped', skip_reason: 'all-cooling-down' } as const
const base = { provider: 'codex', surface: 'chat', onward: false, hop: 0, runtime: 'local' }
const accepts = (props: object) =>
  automaticAccountSwitchAttemptSchema.safeParse({ ...base, ...props }).success

it('reports why each blocked account was cooling down', async () => {
  const accounts = makeCodexAccounts(root, ['alpha', 'bravo', 'charlie'])
  const resolve = (
    marks: Record<string, number>,
    { guesses = {}, ...at }: { updatedAt?: number; signedOutAt?: number; guesses?: object } = {},
    pausedAccounts: { codex?: string[] } = {}
  ) => {
    const session = [0, NOW + 4 * HOUR] as const
    const reading = (id: string, weekly: readonly [number, number]) => ({
      accountId: id,
      rateLimits: makeReading('codex', id, { session, weekly, updatedAt: NOW - 60_000, ...at })
    })
    return resolveNextHostAccount({
      provider: 'codex',
      settings: {
        codexManagedAccounts: accounts,
        pausedAccounts,
        providerAccountOrder: { codex: accounts.map((a) => a.id) },
        accountFallbackCooldowns: { codex: { ...guesses } }
      },
      observations: indexAccountUsageObservations(null, [
        reading('bravo', [100, NOW + 4 * DAY]),
        reading('charlie', [8, NOW + 6 * DAY])
      ]),
      cooldowns: marks,
      launchEnv: {},
      activeAccount: { id: 'alpha', home: accounts[0].managedHomePath },
      affectedChats: [],
      skipHistoryCheck: true,
      now: NOW
    })
  }
  const full = { 'v1:m:bravo:all': NOW + 4 * DAY }
  const staleWeek = { ...full, 'v1:m:charlie:x.w.10080': NOW + 2 * DAY }
  const unnamed = { ...full, 'v1:m:charlie:all': NOW + 2 * DAY }
  const credits = { 'v1:m:charlie:x.credits': NOW + 4 * HOUR }
  const cases = [
    ['later_cycle', staleWeek],
    ['other', { ...staleWeek, 'v1:m:charlie:x.w.300': NOW + 4 * HOUR }],
    ['other', { ...staleWeek, ...credits }, { updatedAt: NOW - 2 * HOUR, guesses: credits }],
    ['unnamed_mark', unnamed],
    ['other', unnamed, { signedOutAt: NOW }],
    ['other', { ...full, 'v1:m:charlie:x.w.10080': NOW + 6 * DAY }]
  ] as const
  for (const [cooldownRoom, marks, usage] of cases) {
    const expected = { reason: 'all-cooling-down', cooldownRoom }
    expect(await resolve(marks, usage), JSON.stringify(marks)).toMatchObject(expected)
    expect(accepts({ ...skip, cooldown_room: cooldownRoom })).toBe(true)
  }
  expect(accepts({ ...skip, skip_reason: 'all-paused', cooldown_room: 'other' })).toBe(false)
  expect(accepts({ outcome: 'moved', cooldown_room: 'other' })).toBe(false)

  // Charlie still has usage, so "all saved accounts are out" would be untrue.
  expect(await resolve(full, {}, { codex: ['charlie'] })).toMatchObject({
    reason: 'available-cooling-down',
    cooldownRoom: 'other'
  })

  const index = vi.spyOn(codec, 'indexProviderCooldowns')
  expect(await resolve(full)).toMatchObject({ candidate: { id: 'charlie' } })
  expect(index).toHaveBeenCalledTimes(1)

  // A half-written login can't be checked, so nobody knows that Charlie is out.
  writeFileSync(join(accounts[2].managedHomePath, 'auth.json'), '{')
  expect(await resolve(full)).toMatchObject({ reason: 'available-cooling-down' })
})
