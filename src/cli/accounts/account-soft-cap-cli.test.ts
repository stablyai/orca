import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DATA_ACCOUNT_RUNTIME_CAPABILITY } from '../../shared/remote-runtime/protocol/account-runtime-capabilities'
import type { RuntimeClient } from '../runtime/client'
import { parseArgs, validateCommandAndFlags } from '../arguments/args'
import { formatCommandHelp } from '../discovery/help'
import { ACCOUNT_COMMAND_SPECS } from '../specs/account'
import { COMPUTER_COMMAND_SPECS } from '../specs/computer'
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

  function makeClient(call: (method: string, params?: unknown) => Promise<unknown>): RuntimeClient {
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

  it('rejects --clear values as boolean flag errors and documents cap flags without altering computer --session', () => {
    const commandPaths = ACCOUNT_COMMAND_SPECS.map((spec) => spec.path)

    const withEquals = parseArgs(
      ['account', 'cap', '--agent', 'codex', '--account', 'work@example.test', '--clear=true'],
      commandPaths,
      ACCOUNT_COMMAND_SPECS
    )
    expect(() => validateCommandAndFlags(ACCOUNT_COMMAND_SPECS, withEquals)).toThrow(
      /--clear does not take a value/
    )

    const withOperand = parseArgs(
      ['account', 'cap', '--agent', 'codex', '--account', 'work@example.test', '--clear', 'true'],
      commandPaths,
      ACCOUNT_COMMAND_SPECS
    )
    expect(() => validateCommandAndFlags(ACCOUNT_COMMAND_SPECS, withOperand)).toThrow(
      /Unknown command/
    )

    const bareClear = parseArgs(
      ['account', 'cap', '--agent', 'codex', '--account', 'work@example.test', '--clear'],
      commandPaths,
      ACCOUNT_COMMAND_SPECS
    )
    expect(() => validateCommandAndFlags(ACCOUNT_COMMAND_SPECS, bareClear)).not.toThrow()
    expect(bareClear.flags.get('clear')).toBe(true)

    const capSpec = ACCOUNT_COMMAND_SPECS.find(
      (spec) => spec.path[0] === 'account' && spec.path[1] === 'cap'
    )!
    const capHelp = formatCommandHelp(capSpec)
    expect(capHelp).toMatch(/--session <1-99\|off>.*5-hour/i)
    expect(capHelp).toMatch(/--weekly <1-99\|off>.*Weekly/i)
    expect(capHelp).toMatch(/--clear\s+Remove/i)
    expect(capHelp).toContain('--agent claude|codex|antigravity')
    expect(capHelp).not.toContain('opencode')

    const computerWithSession = COMPUTER_COMMAND_SPECS.find((spec) =>
      spec.allowedFlags.includes('session')
    )!
    expect(formatCommandHelp(computerWithSession)).toContain(
      '--session <id>        Snapshot namespace for a related computer-use workflow'
    )
  })

  it('rejects unsupported providers on `orca account cap` while allowing all 6 providers on `pause`', async () => {
    const mock = createMockClient()
    const client = makeClient(mock.call)

    for (const unsupported of ['opencode', 'devin', 'muse']) {
      await expect(
        ACCOUNT_HANDLERS['account cap']({
          flags: new Map<string, string | boolean>([
            ['agent', unsupported],
            ['account', 'acc-1'],
            ['session', '30']
          ]),
          client,
          cwd: directory,
          json: true
        })
      ).rejects.toThrow(/claude.*codex.*antigravity/i)

      await expect(
        ACCOUNT_HANDLERS['account cap']({
          flags: new Map<string, string | boolean>([['agent', unsupported]]),
          client,
          cwd: directory,
          json: true
        })
      ).rejects.toThrow(/claude.*codex.*antigravity/i)
    }

    const opencodeClient = makeClient(
      vi.fn(async (method: string, params?: unknown) => {
        if (method === 'status.get') {
          return { result: { capabilities: [DATA_ACCOUNT_RUNTIME_CAPABILITY] } }
        }
        if (method === 'accounts.listData') {
          return {
            result: {
              opencode: { accounts: [{ id: 'oc-1', displayName: 'Work OC' }] }
            }
          }
        }
        if (method === 'accounts.setPaused') {
          return {
            result: {
              provider: 'opencode',
              accountId: 'oc-1',
              paused: true,
              pausedAccounts: { opencode: ['oc-1'] }
            }
          }
        }
        throw new Error(`Unexpected RPC method: ${method} ${JSON.stringify(params)}`)
      })
    )
    await expect(
      ACCOUNT_HANDLERS['account pause']({
        flags: new Map<string, string | boolean>([
          ['agent', 'opencode'],
          ['account', 'oc-1']
        ]),
        client: opencodeClient,
        cwd: directory,
        json: true
      })
    ).resolves.toBeUndefined()
  })
})
