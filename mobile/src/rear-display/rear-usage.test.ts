import { expect, it } from 'vitest'
import { decodeAccountsSnapshot } from '../accounts/accounts-snapshot'
import {
  cachedGroups,
  encodeRearReading,
  readRearReading,
  rearReading,
  rearCacheKey,
  rearSource
} from './rear-cache'
import { antigravityRows, rearUsage, type RearMeter } from './rear-usage'

it('prevents a late cleanup from erasing the replacement pairing or an edited endpoint', () => {
  const host = { id: 'same-id', publicKeyB64: 'desktop', endpoint: 'ws://before:6768' }
  const old = rearSource(host, 'first')
  const moved = rearSource({ ...host, endpoint: 'ws://after:6768' }, 'first')
  const repaired = rearSource(host, 'second')
  const signedIn = rearSource({ ...host, openedBy: 'other' }, 'first')
  const detached = rearSource({ ...host, pairingGeneration: 'fresh' }, 'first')
  for (const source of [moved, repaired, signedIn, detached]) {
    const data = rearReading(old.session, 10, {
      kind: 'tasks',
      running: 1,
      waiting: 0,
      done: 0,
      total: 1
    })
    expect(readRearReading(encodeRearReading(data), source.session, 'tasks', 11)).toBeNull()
    expect(rearCacheKey(source, 'usage')).not.toBe(rearCacheKey(old, 'usage'))
    expect(rearCacheKey(source, 'tasks')).not.toBe(rearCacheKey(old, 'tasks'))
  }
})

it('drops private ids, elapsed windows and readings from a previous pairing', () => {
  const base = { id: 'private-model-id', model: null, minutes: 300, remaining: 0, resetsAt: 2000 }
  const record = rearReading('paired', 1000, {
    kind: 'usage',
    groups: [
      {
        provider: 'codex',
        state: 'ready',
        plan: 'pro',
        meters: [base, { ...base, minutes: 10080, remaining: 72, resetsAt: null }]
      }
    ]
  })
  expect(JSON.stringify(record)).not.toContain('private')
  const raw = encodeRearReading(record) ?? ''
  const restored = readRearReading(raw, 'paired', 'usage', 2000)
  expect(cachedGroups(restored?.data, 2000)).toEqual([
    {
      provider: 'codex',
      state: 'ready',
      plan: 'pro',
      meters: [{ id: '0', model: null, minutes: 10080, remaining: 72, resetsAt: null }]
    }
  ])
  expect(readRearReading(raw, 'repaired', 'usage', 2000)).toBeNull()
  expect(readRearReading(raw, 'paired', 'usage', 999)).toBeNull()
  expect(readRearReading(raw, 'paired', 'usage', 86401000)).toBeNull()
  expect(readRearReading(raw.slice(0, -2), 'paired', 'usage', 2000)).toBeNull()
  expect(
    rearReading('paired', 1000, {
      kind: 'usage',
      groups: [
        {
          provider: 'codex',
          state: 'ready',
          plan: 'pro',
          meters: [{ ...base, remaining: 101 }]
        }
      ]
    })
  ).toBeNull()
})

it('shows only attributed, allowlisted quota data, using rounded remaining capacity', () => {
  const window = {
    usedPercent: 2.5,
    windowMinutes: 10080,
    resetsAt: 9999,
    resetDescription: 'private'
  }
  const base = { session: null, weekly: null, updatedAt: 1, status: 'ok' }
  const snapshot = decodeAccountsSnapshot({
    claude: { accounts: [{ id: 'new', email: 'private@example.com' }], activeAccountId: 'new' },
    codex: { accounts: [], activeAccountId: null },
    rateLimits: {
      claude: {
        ...base,
        provider: 'claude',
        session: window,
        usageMetadata: { readingAccount: { accountId: 'old', runtime: 'host', wslDistro: null } }
      },
      codex: { ...base, provider: 'codex', planType: 'pro', weekly: window },
      antigravity: {
        ...base,
        provider: 'antigravity',
        planType: 'private',
        error: 'private',
        buckets: [
          {
            ...window,
            name: 'Gemini Models',
            group: 'Gemini Models',
            usedPercent: 5,
            windowMinutes: 300
          },
          {
            ...window,
            name: 'Claude and GPT models',
            usedPercent: 0,
            windowMinutes: 300,
            resetsAt: null
          }
        ]
      },
      inactiveClaudeAccounts: [],
      inactiveCodexAccounts: []
    }
  })
  expect(rearUsage(snapshot)).toEqual([
    { provider: 'claude', state: 'unverified', plan: null, meters: [] },
    {
      provider: 'codex',
      state: 'ready',
      plan: 'pro',
      meters: [
        { id: 'weekly//10080/1', model: null, minutes: 10080, remaining: 97, resetsAt: 9999 }
      ]
    },
    {
      provider: 'antigravity',
      state: 'ready',
      plan: null,
      meters: [
        { id: 'bucket/Gemini/300/1', model: 'Gemini', minutes: 300, remaining: 95, resetsAt: 9999 },
        {
          id: 'bucket/Claude / GPT/300/1',
          model: 'Claude / GPT',
          minutes: 300,
          remaining: 100,
          resetsAt: null
        }
      ]
    }
  ])
})

it('matches shuffled quota windows by model and leaves a missing week empty', () => {
  const weekly: RearMeter = {
    id: 'gemini-week',
    model: 'Gemini',
    minutes: 10080,
    remaining: 72,
    resetsAt: null
  }
  const five = { ...weekly, id: 'gemini-five', minutes: 300, remaining: 94 }
  const other: RearMeter = { ...five, id: 'claude-five', model: 'Claude / GPT', remaining: 0 }
  const rows = antigravityRows([weekly, other, five])
  expect(
    rows?.map(([name, periods]) => [
      name,
      periods.get(300)?.remaining,
      periods.get(10080)?.remaining
    ])
  ).toEqual([
    ['Gemini', 94, 72],
    ['Claude / GPT', 0, undefined]
  ])
  expect(antigravityRows([weekly, five, { ...weekly, remaining: 3 }])).toBeNull()
})
