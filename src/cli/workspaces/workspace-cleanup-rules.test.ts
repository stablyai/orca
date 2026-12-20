import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  getDefaultWorkspaceCleanupRules,
  type WorkspaceCleanupRules
} from '../../shared/workspace-cleanup/workspace-cleanup-policy'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { parseArgs, validateCommandAndFlags } from '../arguments/args'
import { dispatch } from '../dispatch/dispatch'
import { RuntimeClient } from '../runtime/client'
import { RuntimeClientError, type RuntimeCallOptions } from '../runtime/connection/types'
import { COMMAND_SPECS } from '../specs'

const PATHS = COMMAND_SPECS.map((s) => s.path)
const CMD = ['workspace', 'cleanup', 'rules']
const set = (...a: string[]) => [...CMD, 'set', ...a]
const BASE: WorkspaceCleanupRules = {
  ...getDefaultWorkspaceCleanupRules(),
  unchanged: { enabled: false, afterDays: 5 },
  inactive: { enabled: false, afterDays: 45, action: 'archive' },
  keepWhen: 'any-local-files'
}
const { botWorkspaces: _omitBot, ...FIVE } = BASE
const reply = (settings: unknown, runtimeId = 'rt-1'): RuntimeRpcSuccess<unknown> => ({
  id: '1',
  ok: true,
  result: { settings },
  _meta: { runtimeId }
})

type Rpc = (m: string, p?: unknown, o?: RuntimeCallOptions) => Promise<RuntimeRpcSuccess<unknown>>

async function runCli(argv: string[], impl: Rpc): Promise<string> {
  const client = new RuntimeClient()
  vi.spyOn(client, 'call').mockImplementation((m, p, o) => impl(m, p, o))
  const lines: string[] = []
  const log = vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => {
    lines.push(a.map(String).join(' '))
  })
  try {
    const parsed = parseArgs(argv, PATHS, COMMAND_SPECS)
    validateCommandAndFlags(COMMAND_SPECS, parsed)
    await dispatch(parsed.commandPath, {
      flags: parsed.flags,
      client,
      cwd: '/tmp',
      json: parsed.flags.has('json'),
      rawArgs: argv
    })
  } finally {
    log.mockRestore()
  }
  return lines.join('\n')
}

afterEach(() => vi.restoreAllMocks())

describe('workspace cleanup rules CLI', () => {
  it('reads 6-rule and 5-rule hosts without leaking other settings', async () => {
    const j = await runCli([...CMD, '--json'], async () =>
      reply({ workspaceCleanupPolicy: BASE, machineName: 'secret-host' }, 'rt-6')
    )
    expect(j).not.toContain('secret-host')
    expect(JSON.parse(j)).toEqual({ id: '1', ok: true, result: BASE, _meta: { runtimeId: 'rt-6' } })

    const t = await runCli(CMD, async () =>
      reply({ workspaceCleanupPolicy: FIVE, workspaceDir: '/private' })
    )
    expect(t).toContain('bot-workspaces: unsupported (update Orca on this host)')
    expect(t).toContain('inactive: off; after 45 day(s); archive')
    expect(t).toContain('keep-when: any-local-files')
    expect(t).not.toContain('/private')
  })

  it('toggles all 6 rules preserving fields and handles 5-rule host compatibility', async () => {
    const cases = [
      ['bot-workspaces', 'botWorkspaces', false],
      ['merged', 'merged', true],
      ['unchanged', 'unchanged', true],
      ['inactive', 'inactive', true],
      ['automation-runs', 'automationRuns', true],
      ['orchestration-workers', 'orchestrationWorkers', true]
    ] as const
    for (const [name, key, target] of cases) {
      let written: unknown
      const out = await runCli(
        set('--rule', name, target ? '--on' : '--off', '--json'),
        async (m, p, o) => {
          if (m === 'settings.get') {
            return reply({ workspaceCleanupPolicy: BASE }, 'rt-9')
          }
          expect(o?.preflightRuntimeId).toBe('rt-9')
          written = o?.requestSelection?.paramsForStatus({ runtimeId: 'rt-9' }) ?? p
          return reply(written, 'rt-9')
        }
      )
      const expected = { ...BASE, [key]: { ...BASE[key], enabled: target } }
      expect(written).toEqual({ workspaceCleanupPolicy: expected })
      expect(JSON.parse(out).result).toEqual({ rule: name, enabled: target, rules: expected })
    }

    let wire5: unknown
    await runCli(set('--rule', 'merged', '--on'), async (m, p, o) => {
      if (m === 'settings.get') {
        return reply({ workspaceCleanupPolicy: FIVE })
      }
      wire5 = o?.requestSelection?.paramsForStatus({ runtimeId: 'rt-1' }) ?? p
      return reply(wire5)
    })
    expect(wire5).toEqual({ workspaceCleanupPolicy: { ...FIVE, merged: { enabled: true } } })
    expect(JSON.stringify(wire5)).not.toContain('botWorkspaces')

    const calls: string[] = []
    await expect(
      runCli(set('--rule', 'bot-workspaces', '--off'), async (m) => {
        calls.push(m)
        return reply({ workspaceCleanupPolicy: FIVE })
      })
    ).rejects.toMatchObject({ code: 'incompatible_runtime' })
    expect(calls).toEqual(['settings.get'])
  })

  it('rejects bad args pre-RPC, bad/changed hosts, redacts pairing codes, and keeps --on scoped', async () => {
    const rpc = vi.fn<Rpc>(async () => reply({}))
    for (const bad of [
      ['--on'],
      ['--rule', 'unknown', '--on'],
      ['--rule', 'merged'],
      ['--rule', 'merged', '--on', '--off'],
      ['--rule', 'merged', '--on=true'],
      ['--rule', 'merged', '--off=false']
    ]) {
      await expect(runCli(set(...bad), rpc)).rejects.toMatchObject({ code: 'invalid_argument' })
    }
    expect(rpc).not.toHaveBeenCalled()

    await expect(runCli(CMD, async () => reply({}))).rejects.toMatchObject({
      code: 'incompatible_runtime'
    })
    await expect(
      runCli(set('--rule', 'merged', '--on'), async (m, _p, o) => {
        if (m === 'settings.get') {
          return reply({ workspaceCleanupPolicy: BASE }, 'rt-old')
        }
        o?.requestSelection?.paramsForStatus({ runtimeId: 'rt-new' })
        return reply({})
      })
    ).rejects.toMatchObject({ code: 'runtime_environment_changed' })

    const timeoutRpc: Rpc = async (m) => {
      if (m === 'settings.get') {
        return reply({ workspaceCleanupPolicy: BASE })
      }
      throw new RuntimeClientError('runtime_timeout', 'Timed out.')
    }
    await expect(
      runCli(set('--rule', 'merged', '--on', '--environment', 'srv'), timeoutRpc)
    ).rejects.toThrow('--environment srv')
    const pairErr = await runCli(
      set('--rule', 'merged', '--on', '--pairing-code', 'orca://pair?token=SECRET9'),
      timeoutRpc
    ).catch((e: Error) => e.message)
    expect(pairErr).toMatch(/workspace cleanup rules.*same paired host/)
    expect(pairErr).not.toContain('SECRET9')

    for (const argv of [
      ['orchestration', 'send', '--to', 'term_1', '--on', 'srv-1', '--subject', 's', '--body', 'b'],
      ['automations', 'create', '--name', 'nightly', '--prompt', 'run', '--on', 'srv-1'],
      ['webhooks', 'check', '--hook', 'hk-1', '--on', 'srv-1']
    ]) {
      const parsed = parseArgs(argv, PATHS, COMMAND_SPECS)
      validateCommandAndFlags(COMMAND_SPECS, parsed)
      expect(parsed.flags.get('on'), argv.join(' ')).toBe('srv-1')
    }
  })
})
