import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { WorkspaceCleanupApplyRulesParams } from '../../shared/rpc-contract/workspace-cleanup/workspace-cleanup-runner-params'
import {
  getDefaultWorkspaceCleanupRules,
  type WorkspaceCleanupRules
} from '../../shared/workspace-cleanup/workspace-cleanup-policy'
import {
  WORKSPACE_CLEANUP_APPLY_TIMEOUT_MS,
  type WorkspaceCleanupApplyResult
} from '../../shared/workspace-cleanup/workspace-cleanup-run'
import { parseArgs, validateCommandAndFlags } from '../arguments/args'
import { dispatch } from '../dispatch/dispatch'
import { RuntimeClient } from '../runtime/client'
import { RuntimeClientError, type RuntimeCallOptions } from '../runtime/connection/types'
import { COMMAND_SPECS } from '../specs'

// Loaded by path at run time so tsconfig.cli.json does not pull in the desktop main module graph.
type RunGateModule = {
  WorkspaceCleanupRunGate: new (
    store: {
      getSettings: () => { workspaceCleanupPolicy?: WorkspaceCleanupRules }
      updateSettingsAndFlush: (
        updates: { workspaceCleanupPolicy?: WorkspaceCleanupRules },
        options?: {
          notifyListeners?: boolean
          shouldUpdate?: (current: { workspaceCleanupPolicy?: WorkspaceCleanupRules }) => boolean
        }
      ) => Promise<void>
    },
    signal: AbortSignal
  ) => {
    apply: (
      input: {
        rules: unknown
        expectedRules: unknown
        worktreeIds: readonly string[]
        timeoutMs: number
      },
      runSelected: (selection: unknown) => Promise<never>
    ) => Promise<WorkspaceCleanupApplyResult>
  }
}

async function loadRunGate(): Promise<RunGateModule> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: matches WorkspaceCleanupRunGate export.
  return (await import(
    join(__dirname, '../../main/workspaces/cleanup/workspace-cleanup-run-gate.ts')
  )) as RunGateModule
}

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
const applyReply = (result: unknown, runtimeId = 'rt-1'): RuntimeRpcSuccess<unknown> => ({
  id: '2',
  ok: true,
  result,
  _meta: { runtimeId }
})
const DONE: WorkspaceCleanupApplyResult = { status: 'done', deleted: 0, freedBytes: 0, kept: 0 }

type Rpc = (m: string, p?: unknown, o?: RuntimeCallOptions) => Promise<RuntimeRpcSuccess<unknown>>

async function runCli(argv: string[], impl: Rpc, lines: string[] = []): Promise<string> {
  const client = new RuntimeClient()
  vi.spyOn(client, 'call').mockImplementation((m, p, o) => impl(m, p, o))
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
    const parsed6 = JSON.parse(j)
    expect(parsed6).toEqual({ id: '1', ok: true, result: BASE, _meta: { runtimeId: 'rt-6' } })
    expect('botWorkspaces' in parsed6.result).toBe(true)

    const j5 = await runCli([...CMD, '--json'], async () =>
      reply({ workspaceCleanupPolicy: FIVE, machineName: 'secret-host' }, 'rt-5')
    )
    expect(j5).not.toContain('secret-host')
    const parsed5 = JSON.parse(j5)
    expect(parsed5).toEqual({ id: '1', ok: true, result: FIVE, _meta: { runtimeId: 'rt-5' } })
    expect('botWorkspaces' in parsed5.result).toBe(false)

    const t = await runCli(CMD, async () =>
      reply({ workspaceCleanupPolicy: FIVE, workspaceDir: '/private' })
    )
    expect(t).toContain('bot-workspaces: unsupported (update Orca on this host)')
    expect(t).toContain('inactive: off; after 45 day(s); archive')
    expect(t).toContain('keep-when: any-local-files')
    expect(t).not.toContain('/private')
  })

  it('toggles all 6 rules via workspaceCleanup.applyRules with CAS params, timeout, and pinning', async () => {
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
      let methodCalled: string | undefined
      let optionsUsed: RuntimeCallOptions | undefined
      const out = await runCli(
        set('--rule', name, target ? '--on' : '--off', '--json'),
        async (m, p, o) => {
          if (m === 'settings.get') {
            return reply({ workspaceCleanupPolicy: BASE }, 'rt-9')
          }
          methodCalled = m
          optionsUsed = o
          written = o?.requestSelection?.paramsForStatus({ runtimeId: 'rt-9' }) ?? p
          return applyReply(DONE, 'rt-9')
        }
      )
      const expected = { ...BASE, [key]: { ...BASE[key], enabled: target } }
      expect(methodCalled).toBe('workspaceCleanup.applyRules')
      expect(optionsUsed?.preflightRuntimeId).toBe('rt-9')
      expect(optionsUsed?.timeoutMs).toBe(WORKSPACE_CLEANUP_APPLY_TIMEOUT_MS + 5_000)
      expect(written).toEqual({
        rules: expected,
        expectedRules: BASE,
        worktreeIds: [],
        timeoutMs: WORKSPACE_CLEANUP_APPLY_TIMEOUT_MS
      })
      expect(WorkspaceCleanupApplyRulesParams.safeParse(written).success).toBe(true)
      expect(JSON.parse(out).result).toEqual({ rule: name, enabled: target, rules: expected })
    }

    let wire5: unknown
    const out5 = await runCli(set('--rule', 'merged', '--on', '--json'), async (m, p, o) => {
      if (m === 'settings.get') {
        return reply({ workspaceCleanupPolicy: FIVE })
      }
      expect(m).toBe('workspaceCleanup.applyRules')
      wire5 = o?.requestSelection?.paramsForStatus({ runtimeId: 'rt-1' }) ?? p
      return applyReply(DONE)
    })
    expect(wire5).toEqual({
      rules: { ...FIVE, merged: { enabled: true } },
      expectedRules: FIVE,
      worktreeIds: [],
      timeoutMs: WORKSPACE_CLEANUP_APPLY_TIMEOUT_MS
    })
    expect(JSON.stringify(wire5)).not.toContain('botWorkspaces')
    const parsedSet5 = JSON.parse(out5)
    expect(parsedSet5.result).toEqual({
      rule: 'merged',
      enabled: true,
      rules: { ...FIVE, merged: { enabled: true } }
    })
    expect('botWorkspaces' in parsedSet5.result.rules).toBe(false)

    const calls: string[] = []
    await expect(
      runCli(set('--rule', 'bot-workspaces', '--off'), async (m) => {
        calls.push(m)
        return reply({ workspaceCleanupPolicy: FIVE })
      })
    ).rejects.toMatchObject({ code: 'incompatible_runtime' })
    expect(calls).toEqual(['settings.get'])
  })

  it('rejects not-saved, missing/unexpected apply status, and pre-applyRules method_not_found', async () => {
    const printed: string[] = []
    const notSavedRpc: Rpc = async (m) =>
      m === 'settings.get'
        ? reply({ workspaceCleanupPolicy: BASE })
        : applyReply({ status: 'not-saved' })

    const envErr = await runCli(
      set('--rule', 'merged', '--on', '--environment', 'srv'),
      notSavedRpc,
      printed
    ).catch((e: unknown) => e)
    expect(envErr).toMatchObject({
      code: 'workspace_cleanup_rules_not_saved',
      message: expect.stringContaining('--environment srv')
    })
    expect(printed).toEqual([])

    const pairNotSaved = await runCli(
      set('--rule', 'merged', '--on', '--pairing-code', 'orca://pair?token=SECRET_CAS'),
      notSavedRpc,
      printed
    ).catch((e: Error) => e.message)
    expect(pairNotSaved).toMatch(/workspace cleanup rules.*same paired host/)
    expect(pairNotSaved).not.toContain('SECRET_CAS')

    for (const badResult of [undefined, null, {}, { status: 'queued' }, 'done']) {
      const badErr = await runCli(
        set('--rule', 'merged', '--on', '--environment', 'srv'),
        async (m) =>
          m === 'settings.get' ? reply({ workspaceCleanupPolicy: BASE }) : applyReply(badResult),
        printed
      ).catch((e: unknown) => e)
      expect(badErr).toMatchObject({
        code: 'invalid_runtime_response',
        message: expect.stringContaining('--environment srv')
      })
    }
    expect(printed).toEqual([])

    const methods: string[] = []
    await expect(
      runCli(set('--rule', 'merged', '--on'), async (m) => {
        methods.push(m)
        if (m === 'settings.get') {
          return reply({ workspaceCleanupPolicy: BASE })
        }
        throw new RuntimeClientError('method_not_found', 'Unknown method')
      })
    ).rejects.toMatchObject({ code: 'incompatible_runtime' })
    expect(methods).toEqual(['settings.get', 'workspaceCleanup.applyRules'])
  })

  it('never reverses a concurrent botWorkspaces opt-out through real WorkspaceCleanupRunGate.apply', async () => {
    const { WorkspaceCleanupRunGate } = await loadRunGate()
    let stored: WorkspaceCleanupRules = {
      ...getDefaultWorkspaceCleanupRules(),
      botWorkspaces: { enabled: true },
      merged: { enabled: false }
    }
    const store = {
      getSettings: () => ({ workspaceCleanupPolicy: stored }),
      updateSettingsAndFlush: async (
        updates: { workspaceCleanupPolicy?: WorkspaceCleanupRules },
        options?: {
          shouldUpdate?: (current: { workspaceCleanupPolicy?: WorkspaceCleanupRules }) => boolean
        }
      ) => {
        if (options?.shouldUpdate && !options.shouldUpdate({ workspaceCleanupPolicy: stored })) {
          return
        }
        if (updates.workspaceCleanupPolicy) {
          stored = updates.workspaceCleanupPolicy
        }
      }
    }
    const gate = new WorkspaceCleanupRunGate(store, new AbortController().signal)
    const runSelected = vi.fn(async () => {
      throw new Error('worktreeIds: [] must never invoke a cleanup pass')
    })

    let concurrentOptOutPending = true
    const hostRpc: Rpc = async (m, p, o) => {
      if (m === 'settings.get') {
        const snapshot = structuredClone(stored)
        if (concurrentOptOutPending) {
          concurrentOptOutPending = false
          stored = { ...stored, botWorkspaces: { enabled: false } }
        }
        return reply({ workspaceCleanupPolicy: snapshot }, 'rt-host')
      }
      expect(m).toBe('workspaceCleanup.applyRules')
      const params = WorkspaceCleanupApplyRulesParams.parse(
        o?.requestSelection?.paramsForStatus({ runtimeId: 'rt-host' }) ?? p
      )
      return applyReply(await gate.apply(params, runSelected), 'rt-host')
    }

    await expect(runCli(set('--rule', 'merged', '--on'), hostRpc)).rejects.toMatchObject({
      code: 'workspace_cleanup_rules_not_saved'
    })
    expect(stored.botWorkspaces.enabled).toBe(false)
    expect(stored.merged.enabled).toBe(false)
    expect(runSelected).not.toHaveBeenCalled()

    const retryOut = await runCli(set('--rule', 'merged', '--on', '--json'), hostRpc)
    expect(JSON.parse(retryOut).result).toEqual({
      rule: 'merged',
      enabled: true,
      rules: { ...stored, botWorkspaces: { enabled: false }, merged: { enabled: true } }
    })
    expect(stored.botWorkspaces.enabled).toBe(false)
    expect(stored.merged.enabled).toBe(true)
    expect(runSelected).not.toHaveBeenCalled()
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
        return applyReply(DONE)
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
