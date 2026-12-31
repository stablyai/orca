import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeClient } from '../runtime/client'
import { ACCOUNT_HANDLERS } from './account'

let directory: string

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-account-soft-cap-cli-'))
})

afterEach(() => {
  vi.restoreAllMocks()
  rmSync(directory, { recursive: true, force: true })
})

describe('orca account cap / pause / unpause CLI handlers', () => {
  function createMockClient() {
    const calls: { method: string; params: unknown }[] = []
    const call = vi.fn(async (method: string, params?: unknown) => {
      calls.push({ method, params })
      if (method === 'accounts.list') {
        return {
          result: {
            claude: { accounts: [], activeAccountId: null },
            codex: {
              accounts: [{ id: 'codex-1', email: 'work@example.test', displayName: 'Work' }],
              activeAccountId: 'codex-1'
            }
          }
        }
      }
      if (method === 'accounts.getSoftUsageCaps') {
        return {
          result: {
            softUsageCaps: { codex: { 'codex-1': { sessionPercent: 30 } } },
            pausedAccounts: {}
          }
        }
      }
      if (method === 'accounts.setSoftUsageCap') {
        return {
          result: {
            provider: 'codex',
            accountId: 'codex-1',
            cap: { sessionPercent: 30, weeklyPercent: 50 },
            softUsageCaps: { codex: { 'codex-1': { sessionPercent: 30, weeklyPercent: 50 } } }
          }
        }
      }
      if (method === 'accounts.setPaused') {
        return {
          result: {
            provider: 'codex',
            accountId: 'codex-1',
            paused: true,
            pausedAccounts: { codex: ['codex-1'] }
          }
        }
      }
      throw new Error(`Unexpected RPC method: ${method}`)
    })
    return { call, calls }
  }

  function makeClient(call: ReturnType<typeof createMockClient>['call']): RuntimeClient {
    return Object.assign(Object.create(null), { call })
  }

  it('views, sets, and clears soft usage caps via `orca account cap`', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const mock = createMockClient()
    const client = makeClient(mock.call)

    await ACCOUNT_HANDLERS['account cap']({
      flags: new Map([['agent', 'codex']]),
      client,
      cwd: directory,
      json: false
    })
    expect(mock.calls.some((c) => c.method === 'accounts.getSoftUsageCaps')).toBe(true)
    expect(log).toHaveBeenCalled()

    await ACCOUNT_HANDLERS['account cap']({
      flags: new Map<string, string | boolean>([
        ['agent', 'codex'],
        ['account', 'work@example.test'],
        ['session', '30'],
        ['weekly', '50']
      ]),
      client,
      cwd: directory,
      json: true
    })
    expect(mock.calls).toContainEqual({
      method: 'accounts.setSoftUsageCap',
      params: { provider: 'codex', accountId: 'codex-1', sessionPercent: 30, weeklyPercent: 50 }
    })

    await ACCOUNT_HANDLERS['account cap']({
      flags: new Map<string, string | boolean>([
        ['agent', 'codex'],
        ['account', 'Work'],
        ['clear', true]
      ]),
      client,
      cwd: directory,
      json: true
    })
    expect(mock.calls).toContainEqual({
      method: 'accounts.setSoftUsageCap',
      params: { provider: 'codex', accountId: 'codex-1', clear: true }
    })
  })

  it('rejects invalid percentages and system account on `orca account cap` and `pause`', async () => {
    const mock = createMockClient()
    const client = makeClient(mock.call)

    await expect(
      ACCOUNT_HANDLERS['account cap']({
        flags: new Map<string, string | boolean>([
          ['agent', 'codex'],
          ['account', 'work@example.test'],
          ['session', '100']
        ]),
        client,
        cwd: directory,
        json: true
      })
    ).rejects.toThrow(/1.*99/)

    await expect(
      ACCOUNT_HANDLERS['account cap']({
        flags: new Map<string, string | boolean>([
          ['agent', 'codex'],
          ['account', 'system'],
          ['session', '30']
        ]),
        client,
        cwd: directory,
        json: true
      })
    ).rejects.toThrow(/system/i)

    await ACCOUNT_HANDLERS['account pause']({
      flags: new Map<string, string | boolean>([
        ['agent', 'codex'],
        ['account', 'work@example.test']
      ]),
      client,
      cwd: directory,
      json: true
    })
    expect(mock.calls).toContainEqual({
      method: 'accounts.setPaused',
      params: { provider: 'codex', accountId: 'codex-1', paused: true }
    })
  })
})
