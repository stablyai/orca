import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeRpcSuccess } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import { WorkspaceCleanupApplyRulesParams } from '#shared/rpc-contract/workspace-cleanup/workspace-cleanup-runner-params'
import {
  getDefaultWorkspaceCleanupRules,
  type WorkspaceCleanupRules
} from '#shared/workspace-cleanup/workspace-cleanup-policy'
import type { WorkspaceCleanupApplyResult } from '#shared/workspace-cleanup/workspace-cleanup-run'
import { parseArgs, validateCommandAndFlags } from '../arguments/args'
import { dispatch } from '../dispatch/dispatch'
import { RuntimeClient } from '../runtime/client'
import type { RuntimeCallOptions } from '../runtime/connection/types'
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

  it('sets the keep rule and age-based rule thresholds through real WorkspaceCleanupRunGate.apply', async () => {
    const { WorkspaceCleanupRunGate } = await loadRunGate()
    let stored: WorkspaceCleanupRules = {
      ...getDefaultWorkspaceCleanupRules(),
      unchanged: { enabled: false, afterDays: 1 },
      inactive: { enabled: false, afterDays: 30, action: 'delete' }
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
    const hostRpc: Rpc = async (m, p) => {
      if (m === 'settings.get') {
        return reply({ workspaceCleanupPolicy: structuredClone(stored) }, 'rt-host')
      }
      expect(m).toBe('workspaceCleanup.applyRules')
      const params = WorkspaceCleanupApplyRulesParams.parse(p)
      return applyReply(await gate.apply(params, runSelected), 'rt-host')
    }

    const updated = await runCli(
      set('--rule', 'inactive', '--after-days', '14', '--keep-when', 'any-local-files', '--json'),
      hostRpc
    )
    expect(JSON.parse(updated).result).toMatchObject({
      rule: 'inactive',
      enabled: false,
      afterDays: 14,
      keepWhen: 'any-local-files'
    })
    expect(stored.inactive).toEqual({ enabled: false, afterDays: 14, action: 'delete' })
    expect(stored.unchanged).toEqual({ enabled: false, afterDays: 1 })
    expect(stored.keepWhen).toBe('any-local-files')

    const combined = await runCli(
      set('--rule', 'unchanged', '--after-days', '7', '--on', '--json'),
      hostRpc
    )
    expect(JSON.parse(combined).result).toMatchObject({
      rule: 'unchanged',
      enabled: true,
      afterDays: 7,
      rules: { unchanged: { enabled: true, afterDays: 7 }, keepWhen: 'any-local-files' }
    })
    expect(stored.unchanged).toEqual({ enabled: true, afterDays: 7 })
    expect(stored.keepWhen).toBe('any-local-files')
    expect(runSelected).not.toHaveBeenCalled()
  })

  it('rejects missing, out-of-range or mismatched rule setting flags before calling the host', async () => {
    const rpc: Rpc = async () => {
      throw new Error('unexpected RPC')
    }
    for (const args of [
      [],
      ['--after-days', '7'],
      ['--rule', 'merged', '--after-days', '7'],
      ['--rule', 'unchanged', '--after-days', '0'],
      ['--rule', 'unchanged', '--after-days', '3651'],
      ['--keep-when', 'sometimes'],
      ['--keep-when=', '--rule', 'merged', '--on'],
      ['--rule=', '--keep-when', 'any-local-files'],
      ['--after-days=', '--rule', 'merged', '--on'],
      ['--rule', 'merged', '--after-days='],
      ['--on']
    ]) {
      await expect(runCli(set(...args), rpc)).rejects.toMatchObject({ code: 'invalid_argument' })
    }
  })
})
