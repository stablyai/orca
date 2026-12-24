import { beforeEach, describe, expect, it, vi } from 'vitest'
import { TUI_AGENT_AUTO_PICK_ORDER } from '../../../../../../../../shared/agent-launch/catalog/tui-agent-selection'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import { OrcaRuntimeWithGetTerminalInteractiveWait } from '../../../../../../terminal/wait/terminal-interactive-wait'
import type { WorkerStartInput } from '../worker-start-input'
import type { TuiAgent } from '../../../../../../../../shared/agent-launch/catalog/tui-agent'

const detectAgentsOnHost = vi.fn()
const assertAgentDetectionHostRunning = vi.fn()

vi.mock('electron', () => ({
  BrowserWindow: { fromId: vi.fn(() => null) },
  webContents: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  app: { getPath: vi.fn(() => '/tmp') }
}))

vi.mock('../../../../../../../preflight/workspace-agent-detection', () => ({
  HOST_DEFAULT_AGENT_DETECTION: { kind: 'local' },
  resolveConfiguredWindowsAgentDetectionHost: () => ({ kind: 'local' }),
  assertAgentDetectionHostRunning: (...args: unknown[]) => assertAgentDetectionHostRunning(...args),
  detectAgentsOnHost: (...args: unknown[]) => detectAgentsOnHost(...args)
}))

import { prepareLocalWorkerStart, withDefaultWorkerAgent } from './worker-start-validation'

function fakeRuntime(
  defaultTuiAgent: TuiAgent | 'blank' | null,
  disabledTuiAgents: TuiAgent[] = []
): { runtime: OrcaRuntimeService } {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: validation reads only agent-launch settings, the store, and the real launcher validator.
  const runtime = {
    store: { getSettings: () => ({ defaultTuiAgent, disabledTuiAgents }) },
    requireStore: () => ({ getSettings: () => ({ agentCmdOverrides: undefined }) }),
    getClientAgentLaunchSettings: () => ({ defaultTuiAgent, disabledTuiAgents }),
    getClientSettings: () => ({ disabledTuiAgents }),
    validateOrchestrationAgentLauncher:
      OrcaRuntimeWithGetTerminalInteractiveWait.prototype.validateOrchestrationAgentLauncher
  } as unknown as OrcaRuntimeService
  return { runtime }
}

const baseParams: WorkerStartInput = { task: 'task_1', from: 'term_1', worktree: 'current' }
const MISSING_AGENT =
  'An enabled --agent (or an enabled default agent in Settings) is required when worker-start creates a terminal.'

beforeEach(() => {
  detectAgentsOnHost.mockReset()
  detectAgentsOnHost.mockResolvedValue([])
  assertAgentDetectionHostRunning.mockReset()
  assertAgentDetectionHostRunning.mockResolvedValue(undefined)
})

describe('worker-start missing-agent hint', () => {
  it('lists only installed enabled agents when host detection succeeds', async () => {
    detectAgentsOnHost.mockResolvedValue(['codex', 'claude', 'goose'])

    await expect(
      prepareLocalWorkerStart({
        params: { from: 'coordinator', spec: 'test' },
        createsWorktree: false,
        runtime: fakeRuntime(null, ['goose']).runtime
      })
    ).rejects.toThrow(`${MISSING_AGENT} Pass --agent with one of: claude, codex.`)
    expect(detectAgentsOnHost).toHaveBeenCalledTimes(1)
  })

  it('falls back to enabled agents when host detection cannot be read', async () => {
    detectAgentsOnHost.mockRejectedValue(new Error('probe failed'))

    await expect(
      prepareLocalWorkerStart({
        params: { from: 'coordinator', spec: 'test' },
        createsWorktree: false,
        runtime: fakeRuntime(null, ['goose']).runtime
      })
    ).rejects.toThrow(/Pass --agent with one of the enabled agents: claude, /)
  })

  it('skips host detection when every agent is disabled', async () => {
    await expect(
      prepareLocalWorkerStart({
        params: { from: 'coordinator', spec: 'test' },
        createsWorktree: false,
        runtime: fakeRuntime(null, [...TUI_AGENT_AUTO_PICK_ORDER]).runtime
      })
    ).rejects.toThrow(MISSING_AGENT)
    expect(detectAgentsOnHost).not.toHaveBeenCalled()
  })

  it('deduplicates concurrent missing-agent detection calls', async () => {
    let resolveDetect!: (agents: string[]) => void
    detectAgentsOnHost.mockImplementation(
      () =>
        new Promise<string[]>((resolve) => {
          resolveDetect = resolve
        })
    )
    const { runtime } = fakeRuntime(null)
    const calls = Array.from({ length: 12 }, () =>
      prepareLocalWorkerStart({
        params: { from: 'coordinator', spec: 'test' },
        createsWorktree: false,
        runtime
      }).catch((err: Error) => err.message)
    )
    await Promise.resolve()
    resolveDetect(['claude', 'codex'])
    const messages = await Promise.all(calls)

    expect(detectAgentsOnHost).toHaveBeenCalledTimes(1)
    for (const msg of messages) {
      expect(msg).toContain('Pass --agent with one of: claude, codex.')
    }
  })
})

describe('worker-start agent resolution', () => {
  it('falls back to the Settings default agent when --agent is omitted', async () => {
    const result = await prepareLocalWorkerStart({
      params: baseParams,
      createsWorktree: false,
      runtime: fakeRuntime('claude').runtime
    })
    expect(result.agent).toBe('claude')
    expect(result.launch.receipt.requested.agent).toBe('claude')
  })

  // Why: the start mode and the OpenCode model probe read params.agent before validation runs.
  it('fills an omitted --agent up front, but never for an explicit agent or a reused terminal', () => {
    const { runtime } = fakeRuntime('opencode')
    expect(withDefaultWorkerAgent(runtime, baseParams).agent).toBe('opencode')
    expect(withDefaultWorkerAgent(runtime, { ...baseParams, agent: 'codex' }).agent).toBe('codex')
    expect(withDefaultWorkerAgent(runtime, { ...baseParams, terminal: 'term_2' }).agent).toBe(
      undefined
    )
    expect(
      withDefaultWorkerAgent(fakeRuntime('claude', ['claude']).runtime, baseParams).agent
    ).toBe(undefined)
  })

  it('rejects a mistyped --agent instead of falling back to the default', async () => {
    await expect(
      prepareLocalWorkerStart({
        params: { ...baseParams, agent: 'codx' },
        createsWorktree: false,
        runtime: fakeRuntime('claude').runtime
      })
    ).rejects.toMatchObject({
      code: 'agent_unconfigured',
      message: '--agent "codx" is not an agent id or a configured command alias.'
    })
  })

  it('still fails when --agent is omitted and no usable default exists', async () => {
    for (const { runtime } of [
      fakeRuntime(null),
      fakeRuntime('blank'),
      fakeRuntime('claude', ['claude'])
    ]) {
      await expect(
        prepareLocalWorkerStart({ params: baseParams, createsWorktree: false, runtime })
      ).rejects.toMatchObject({
        code: 'agent_unconfigured',
        message: expect.stringContaining('--agent')
      })
    }
  })
})
