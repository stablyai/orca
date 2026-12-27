import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CodexManagedAccount } from '#shared/agent-accounts/managed-account-types'
import { holdsCodexSlotLogin } from '../../codex-accounts/credentials/codex-running-login-proof'
import { CodexChatUsageReports } from '../../codex/structured/session-lifecycle/codex-chat-usage-reports'
import { codexConversationStartedAt } from '../../providers/accounts/codex-terminal-usage-report'
import { UsageReadingsStore } from '../readings/usage-readings-store'
import { RateLimitService } from './rate-limit-service'

const NOW = Date.UTC(2026, 4, 15, 12, 0, 0)
const HOUR = 3_600_000
let root = ''
let service: RateLimitService
let accounts: CodexManagedAccount[] = []

const homeOf = (id: string) => join(root, id)
const signIn = (id: string, login = id) => {
  mkdirSync(homeOf(id), { recursive: true })
  const claims = {
    email: `${login}@example.test`,
    'https://api.openai.com/auth': { chatgpt_account_id: `workspace-${login}` }
  }
  const token = `e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.sig`
  writeFileSync(
    join(homeOf(id), 'auth.json'),
    JSON.stringify({
      auth_mode: 'chatgpt',
      tokens: {
        id_token: token,
        access_token: token,
        refresh_token: 'refresh',
        account_id: `workspace-${login}`
      }
    })
  )
}
const chat = (id: string, startedAt = NOW - HOUR) => {
  const reports = new CodexChatUsageReports(
    (report) => service.recordRunningCodex(report),
    Date.now
  )
  reports.runsOn({ home: homeOf(id), env: {}, startedAt: async () => startedAt })
  return (usedPercent: number, replayed = false) =>
    reports.observe(
      'account/rateLimits/updated',
      {
        rateLimits: {
          limitId: 'codex',
          primary: { usedPercent, windowDurationMins: 300, resetsAt: (NOW + HOUR) / 1000 }
        }
      },
      replayed
    )
}
/** The last stored number per account, once every earlier report was judged. */
let marks = 0
const stored = async () => {
  marks += 1
  const mark = marks
  chat('marker')(mark)
  return vi.waitFor(async () => {
    const { series } = await service.getUsageReadings()
    const { marker, ...others } = Object.fromEntries(
      Object.entries(series).map(([key, { points }]) => [key.split('|')[2], points.at(-1)?.[1]])
    )
    expect(marker).toBe(mark)
    return others
  })
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  root = mkdtempSync(join(tmpdir(), 'orca-running-codex-'))
  vi.stubEnv('CODEX_HOME', join(root, 'system'))
  accounts = ['a', 'b', 'marker'].map((id) => ({
    id,
    email: `${id}@example.test`,
    managedHomePath: homeOf(id),
    providerAccountId: `workspace-${id}`,
    workspaceAccountId: `workspace-${id}`,
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: NOW - 2 * HOUR
  }))
  accounts.forEach(({ id }) => signIn(id))
  service = new RateLimitService()
  service.setReadingsStore(new UsageReadingsStore(join(root, 'readings.json')))
  service.setLiveUsageAccountResolver((_provider, home) => {
    const account = accounts.find((row) => row.managedHomePath === home)
    return (
      account && {
        account: { accountId: account.id, runtime: 'host', wslDistro: null },
        selectedOnHost: account.id === 'a',
        credentialRevision: account.lastAuthenticatedAt
      }
    )
  })
  service.setCodexLoginProof((login) =>
    holdsCodexSlotLogin({ codexManagedAccounts: accounts }, login)
  )
})

afterEach(() => {
  service.stop()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  vi.useRealTimers()
  rmSync(root, { recursive: true, force: true })
})

it('stores what running Codexes report under the login their folder holds, and nothing it cannot prove', async () => {
  const request = vi.spyOn(globalThis, 'fetch')
  const [a, b] = [chat('a'), chat('b')]
  a(31)
  b(52)
  expect(await stored()).toEqual({ a: 31, b: 52 })

  // Repeated by a kept server, begun before the last sign-in, another login in the folder.
  a(20, true)
  chat('a', NOW - 3 * HOUR)(60)
  signIn('b', 'stranger')
  b(61)
  expect(await stored()).toEqual({ a: 31, b: 52 })

  accounts[0] = { ...accounts[0], signedOutAt: NOW }
  a(62)
  expect(await stored()).toEqual({ a: 31, b: 52 })
  expect(request).not.toHaveBeenCalled()
})

it('dates a terminal conversation by its id, never by a file without one', () => {
  const started = NOW.toString(16).padStart(12, '0')
  const id = `${started.slice(0, 8)}-${started.slice(8)}-7abc-8def-0123456789ab`
  expect(
    codexConversationStartedAt(`/x/sessions/2026/05/15/rollout-2026-05-15T12-00-00-${id}.jsonl`)
  ).toBe(NOW)
  expect(codexConversationStartedAt('/x/rollout-old.jsonl')).toBeUndefined()
})
