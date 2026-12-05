import { describe, expect, it, vi } from 'vitest'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import { OrcaRuntimeWithGetTerminalInteractiveWait } from '../../../../../../terminal/wait/terminal-interactive-wait'
import type { TuiAgent } from '../../../../../../../../shared/agent-launch/catalog/tui-agent'
import {
  prepareLocalWorkerStart,
  validateFederatedWorkerStartPlacement
} from './worker-start-validation'

vi.mock('electron', () => ({
  BrowserWindow: { fromId: vi.fn(() => null) },
  webContents: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  app: { getPath: vi.fn(() => '/tmp') }
}))

function fakeRuntime(
  defaultTuiAgent: TuiAgent | 'blank' | null,
  disabledTuiAgents: TuiAgent[] = []
): { runtime: OrcaRuntimeService; resolveDefault: ReturnType<typeof vi.fn> } {
  const resolveDefault = vi.fn(() => ({ defaultTuiAgent, disabledTuiAgents }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: validation reads only agent-launch settings and the real launcher validator.
  const runtime = {
    store: { getSettings: () => ({ defaultTuiAgent, disabledTuiAgents }) },
    getClientAgentLaunchSettings: resolveDefault,
    getClientSettings: () => ({ disabledTuiAgents }),
    validateOrchestrationAgentLauncher:
      OrcaRuntimeWithGetTerminalInteractiveWait.prototype.validateOrchestrationAgentLauncher
  } as unknown as OrcaRuntimeService
  return { runtime, resolveDefault }
}

const baseParams = { task: 'task_1', from: 'term_1', worktree: 'current' }

function captureError(run: () => unknown): unknown {
  try {
    run()
  } catch (error) {
    return error
  }
  throw new Error('expected the call to throw')
}

describe('worker-start agent resolution', () => {
  it('falls back to the Settings default agent when --agent is omitted', () => {
    const result = prepareLocalWorkerStart({
      params: baseParams,
      createsWorktree: false,
      runtime: fakeRuntime('claude').runtime
    })
    expect(result.agent).toBe('claude')
    expect(result.launch.receipt.requested.agent).toBe('claude')
  })

  it('keeps an explicit --agent over the Settings default', () => {
    const result = prepareLocalWorkerStart({
      params: { ...baseParams, agent: 'codex' },
      createsWorktree: false,
      runtime: fakeRuntime('claude').runtime
    })
    expect(result.agent).toBe('codex')
  })

  it('rejects a mistyped --agent instead of falling back to the default', () => {
    for (const agent of ['codx', '']) {
      expect(
        captureError(() =>
          prepareLocalWorkerStart({
            params: { ...baseParams, agent },
            createsWorktree: false,
            runtime: fakeRuntime('claude').runtime
          })
        )
      ).toMatchObject({
        code: 'agent_unconfigured',
        message: `--agent "${agent}" is not an agent id or a configured command alias.`
      })
    }
  })

  // Why: only the worker host knows its configured command aliases, so it validates the name.
  it('leaves a non-id remote --agent for the worker host to resolve', () => {
    expect(() =>
      validateFederatedWorkerStartPlacement({ ...baseParams, agent: 'codex-fugu' }, false)
    ).not.toThrow()
  })

  it('resolves a configured command alias instead of the Settings default', () => {
    const { runtime, resolveDefault } = fakeRuntime('claude')
    const resolveAlias = vi.fn((name: string) => (name === 'codex-fugu' ? 'codex' : undefined))
    Object.assign(runtime, { resolveOrchestrationAgentLauncher: resolveAlias })
    const started = prepareLocalWorkerStart({
      params: { ...baseParams, agent: 'codex-fugu' },
      createsWorktree: false,
      runtime
    })
    expect(started.agent).toBe('codex')
    expect(resolveDefault).not.toHaveBeenCalled()
  })

  it('still fails when --agent is omitted and no usable default exists', () => {
    for (const { runtime } of [
      fakeRuntime(null),
      fakeRuntime('blank'),
      fakeRuntime('claude', ['claude'])
    ]) {
      expect(
        captureError(() =>
          prepareLocalWorkerStart({ params: baseParams, createsWorktree: false, runtime })
        )
      ).toMatchObject({
        code: 'agent_unconfigured',
        message: expect.stringContaining('--agent')
      })
    }
  })

  it('refuses an explicit --agent that Settings disables', () => {
    expect(
      captureError(() =>
        prepareLocalWorkerStart({
          params: { ...baseParams, agent: 'codex' },
          createsWorktree: false,
          runtime: fakeRuntime('claude', ['codex']).runtime
        })
      )
    ).toMatchObject({ code: 'agent_unconfigured' })
  })

  it('does not consult the default when reusing a terminal', () => {
    const { runtime, resolveDefault } = fakeRuntime('claude')
    const result = prepareLocalWorkerStart({
      params: { ...baseParams, terminal: 'term_2' },
      createsWorktree: false,
      runtime
    })
    expect(result.agent).toBeUndefined()
    expect(resolveDefault).not.toHaveBeenCalled()
  })
})
