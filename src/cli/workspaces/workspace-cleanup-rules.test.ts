import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeRpcSuccess } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import { WorkspaceCleanupApplyRulesParams } from '#shared/rpc-contract/workspace-cleanup/workspace-cleanup-runner-params'
import {
  getDefaultWorkspaceCleanupRules,
  type WorkspaceCleanupRules
} from '#shared/workspace-cleanup/workspace-cleanup-policy'
import type {
  WorkspaceCleanupApplyResult,
  WorkspaceCleanupRun
} from '#shared/workspace-cleanup/workspace-cleanup-run'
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

afterEach(() => {
  vi.restoreAllMocks()
  process.exitCode = undefined
})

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
})

describe('workspace cleanup run CLI', () => {
  const RUN = ['workspace', 'cleanup', 'run']
  const RUN_JSON = [...RUN, '--json']
  const receipt = (fields: Partial<WorkspaceCleanupRun> = {}): WorkspaceCleanupRun => ({
    id: 'run-1',
    trigger: 'cli',
    startedAt: 1,
    finishedAt: 2,
    counts: { removed: 0, archived: 0, kept: 0, failed: 0 },
    freedBytes: 0,
    rows: [],
    ...fields
  })
  // runNow is the only call: --json skips the no-rule lookup, and a failed row is not an empty receipt.
  const runCleanup = (argv: string[], run: WorkspaceCleanupRun) =>
    runCli(argv, async (method) => {
      expect(method).toBe('workspaceCleanup.runNow')
      return applyReply(run)
    })

  it('exits 1 with the receipt still printed for a failed removal, and 0 for a clean run', async () => {
    const failed = receipt({
      counts: { removed: 0, archived: 0, kept: 0, failed: 1 },
      rows: [
        {
          worktreeId: 'repo-1::/work/probe',
          repoId: 'repo-1',
          repoName: 'probe',
          displayName: 'probe',
          branch: 'probe',
          path: '/work/probe',
          outcome: 'failed',
          error: 'EBUSY'
        }
      ]
    })

    expect(await runCleanup(RUN, failed)).toMatch(/^Removed 0, kept 0, failed 1\./)
    expect(process.exitCode).toBe(1)

    process.exitCode = undefined
    expect(JSON.parse(await runCleanup(RUN_JSON, failed)).result.counts.failed).toBe(1)
    expect(process.exitCode).toBe(1)

    process.exitCode = undefined
    const clean = JSON.parse(await runCleanup(RUN_JSON, receipt()))
    expect(clean.result.counts).toEqual({ removed: 0, archived: 0, kept: 0, failed: 0 })
    expect(process.exitCode).toBeUndefined()
  })

  it('exits 1 when the run stopped early or a chat deletion failed, with no failed workspace', async () => {
    const stopped = receipt({ error: 'git failed' })
    const chats = receipt({ chatHistory: { deleted: 2, failed: 1, freedBytes: 0 } })

    expect(JSON.parse(await runCleanup(RUN_JSON, stopped)).result.error).toBe('git failed')
    expect(process.exitCode).toBe(1)

    process.exitCode = undefined
    expect(JSON.parse(await runCleanup(RUN_JSON, chats)).result.chatHistory).toEqual({
      deleted: 2,
      failed: 1,
      freedBytes: 0
    })
    expect(process.exitCode).toBe(1)
  })
})
