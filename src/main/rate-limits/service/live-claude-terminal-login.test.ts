import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ClaudeManagedAccount } from '#shared/agent-accounts/managed-account-types'
import { holdsClaudeSlotLogin } from '../../claude-accounts/profiles/routing/claude-reported-login-proof'
import { UsageReadingsStore } from '../readings/usage-readings-store'
import { RateLimitService } from './rate-limit-service'

const root = mkdtempSync(join(tmpdir(), 'orca-terminal-login-'))
const homeOf = (id: string) => join(root, id)
const signIn = (id: string, email: string) => {
  mkdirSync(homeOf(id), { recursive: true })
  writeFileSync(
    join(homeOf(id), '.claude.json'),
    JSON.stringify({ oauthAccount: { emailAddress: email, organizationUuid: `org-${email}` } })
  )
}
const HOUR = 3_600_000
const NOW = Date.UTC(2026, 4, 15, 12, 0, 0)
const stops: (() => void)[] = []

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
})

afterEach(() => {
  vi.useRealTimers()
  stops.splice(0).forEach((stop) => stop())
  rmSync(root, { recursive: true, force: true })
})

/** A headless host as after a restart: no window, no viewer and no usage read yet. */
function headlessHost() {
  const accounts = ['a', 'b', 'marker'].map((id): ClaudeManagedAccount => ({
    id,
    email: `${id}@example.test`,
    organizationUuid: `org-${id}@example.test`,
    managedAuthPath: '',
    authMethod: 'subscription-oauth',
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: NOW - 2 * HOUR
  }))
  let selected = 'a'
  const request = vi.spyOn(globalThis, 'fetch')
  const start = () => {
    const service = new RateLimitService()
    service.setReadingsStore(new UsageReadingsStore(join(root, 'readings.json')))
    service.setLiveUsageAccountResolver((_provider, home) => {
      const account = accounts.find(({ id }) => homeOf(id) === home)
      return (
        account && {
          account: { accountId: account.id, runtime: 'host', wslDistro: null },
          selectedOnHost: selected === account.id,
          credentialRevision: account.lastAuthenticatedAt
        }
      )
    })
    service.setClaudeLoginProof((accountId, startedAt) =>
      holdsClaudeSlotLogin(
        {
          savedAccount: (id) => accounts.find((account) => account.id === id),
          savedAccounts: () => accounts,
          accountHome: homeOf,
          userHome: root,
          systemDefaultLoginAsync: async () => null
        },
        accountId,
        startedAt
      )
    )
    stops.push(() => service.stop())
    return service
  }
  const report = (service: RateLimitService, id: string, used: number, ageMs = HOUR) =>
    service.ingestLiveClaudeRateLimits({
      configDir: homeOf(id),
      sessionId: `session-${id}-${used}`,
      durationMs: ageMs,
      fiveHour: { used_percentage: used, resets_at: Math.floor(NOW / 1000) + 7_200 },
      sevenDay: null
    })
  let marks = 0
  /** The last stored number per account, once every earlier report was judged. */
  const stored = async (service: RateLimitService) => {
    marks += 1
    signIn('marker', 'marker@example.test')
    report(service, 'marker', marks)
    return vi.waitFor(async () => {
      const { series } = await service.getUsageReadings()
      const { marker, ...others } = Object.fromEntries(
        Object.entries(series).map(([key, { points }]) => [key.split('|')[2], points.at(-1)?.[1]])
      )
      expect(marker).toBe(marks)
      return others
    })
  }
  return { accounts, select: (id: string) => (selected = id), start, report, stored, request }
}

it('records unwatched terminals under the account whose login their folder holds, and nothing it cannot prove', async () => {
  signIn('a', 'a@example.test')
  signIn('b', 'b@example.test')
  const host = headlessHost()
  const service = host.start()

  host.report(service, 'a', 31)
  host.report(service, 'b', 52)
  expect(await host.stored(service)).toEqual({ a: 31, b: 52 })

  host.select('b')
  host.report(service, 'a', 33)
  expect(await host.stored(service)).toEqual({ a: 33, b: 52 })

  // Another login in the folder, a session older than the sign-in, a signed-out account.
  signIn('b', 'stranger@example.test')
  host.report(service, 'b', 60)
  host.report(service, 'a', 61, 3 * HOUR)
  expect(await host.stored(service)).toEqual({ a: 33, b: 52 })
  host.accounts[0].signedOutAt = NOW
  host.report(service, 'a', 62)
  expect(await host.stored(service)).toEqual({ a: 33, b: 52 })
  expect(host.request).not.toHaveBeenCalled()
})

it('does not record an idle session that repeats an old number after a restart', async () => {
  signIn('a', 'a@example.test')
  const host = headlessHost()
  const before = host.start()
  host.report(before, 'a', 71)
  await host.stored(before)
  before.stop()

  const after = host.start()
  host.report(after, 'a', 40)
  expect(await host.stored(after)).toEqual({ a: 71 })
})
