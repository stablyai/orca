import { beforeEach, describe, expect, it, vi } from 'vitest'
import { TUI_AGENT_AUTO_PICK_ORDER } from '../../../../../../../../shared/agent-launch/catalog/tui-agent-selection'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'

const detectAgentsOnHost = vi.fn()
const assertAgentDetectionHostRunning = vi.fn()

vi.mock('../../../../../../../preflight/workspace-agent-detection', () => ({
  HOST_DEFAULT_AGENT_DETECTION: { kind: 'local' },
  resolveConfiguredWindowsAgentDetectionHost: () => ({ kind: 'local' }),
  assertAgentDetectionHostRunning: (...args: unknown[]) => assertAgentDetectionHostRunning(...args),
  detectAgentsOnHost: (...args: unknown[]) => detectAgentsOnHost(...args)
}))

import {
  prepareFederationAttachmentWorkerStart,
  prepareLocalWorkerStart,
  validateFederatedWorkerStartPlacement
} from './worker-start-validation'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'

function fakeRuntime(disabledTuiAgents: string[] = []): OrcaRuntimeService {
  const stub = {
    getClientSettings: () => ({ disabledTuiAgents }),
    requireStore: () => ({ getSettings: () => ({ agentCmdOverrides: undefined }) })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: missing-agent validation only reads getClientSettings and requireStore on this test stub.
  return stub as OrcaRuntimeService
}

describe('worker-start missing-agent hint', () => {
  beforeEach(() => {
    detectAgentsOnHost.mockReset()
    assertAgentDetectionHostRunning.mockReset()
    assertAgentDetectionHostRunning.mockResolvedValue(undefined)
  })

  it('lists only installed enabled agents when host detection succeeds', async () => {
    detectAgentsOnHost.mockResolvedValue(['codex', 'claude', 'goose'])

    await expect(
      prepareLocalWorkerStart({
        params: { from: 'coordinator', spec: 'test' },
        createsWorktree: false,
        runtime: fakeRuntime(['goose'])
      })
    ).rejects.toThrow(
      'A configured --agent is required when worker-start creates a terminal. Pass --agent with one of: claude, codex.'
    )
    expect(detectAgentsOnHost).toHaveBeenCalledTimes(1)
  })

  it('falls back to enabled agents when host detection cannot be read', async () => {
    detectAgentsOnHost.mockRejectedValue(new Error('probe failed'))

    await expect(
      prepareLocalWorkerStart({
        params: { from: 'coordinator', spec: 'test' },
        createsWorktree: false,
        runtime: fakeRuntime(['goose'])
      })
    ).rejects.toThrow(/Pass --agent with one of the enabled agents: claude, /)
  })

  it('skips host detection when every agent is disabled', async () => {
    await expect(
      prepareLocalWorkerStart({
        params: { from: 'coordinator', spec: 'test' },
        createsWorktree: false,
        runtime: fakeRuntime([...TUI_AGENT_AUTO_PICK_ORDER])
      })
    ).rejects.toThrow('A configured --agent is required when worker-start creates a terminal.')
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
    const runtime = fakeRuntime([])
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

function expectInvalidOptionsError(
  error: unknown,
  expectedOptions: string[],
  expectedTarget: string
): void {
  expect(error).toBeInstanceOf(OrchestrationError)
  if (!(error instanceof OrchestrationError)) {
    return
  }
  expect(error.code).toBe('invalid_argument')
  for (const option of expectedOptions) {
    expect(error.message).toContain(option)
  }
  expect(error.message).toContain(expectedTarget)
  expect(error.data).toMatchObject({
    invalidOptions: expectedOptions,
    nextSteps: expect.arrayContaining([expect.stringContaining(expectedOptions.join(', '))])
  })
}

describe('worker-start creation and setup option refusals', () => {
  it('names offending CLI flags on local worker-start reuse', async () => {
    const caught = await prepareLocalWorkerStart({
      params: {
        from: 'coordinator',
        spec: 'test',
        name: 'worker-a',
        baseBranch: 'main',
        setup: 'skip'
      },
      createsWorktree: false,
      runtime: fakeRuntime([])
    }).catch((err: unknown) => err)

    expectInvalidOptionsError(
      caught,
      ['--name', '--base-branch', '--setup'],
      'new-child or new-top-level worktrees'
    )
  })

  it('names offending CLI flags on federated worker-start placement', () => {
    let caught: unknown
    try {
      validateFederatedWorkerStartPlacement(
        { from: 'coordinator', spec: 'test', repo: 'org/repo' },
        false
      )
    } catch (err) {
      caught = err
    }

    expectInvalidOptionsError(caught, ['--repo'], 'remote new-child or new-top-level worktrees')
  })

  it('names internal setupSource without -- prefix on federation attachment start', async () => {
    const caught = await prepareFederationAttachmentWorkerStart({
      params: {
        runId: 'run-1',
        dispatchId: 'disp-1',
        taskId: 'task-1',
        taskSpec: 'test',
        protocolVersion: 3,
        worktree: 'id:wt-1',
        setupSource: 'orchestration_default'
      },
      createsWorktree: false,
      runtime: fakeRuntime([])
    }).catch((err: unknown) => err)

    expectInvalidOptionsError(caught, ['setupSource'], 'remote new-top-level worktrees')
  })

  it('tells callers to remove --terminal and pass --agent (and --repo for remote creation)', async () => {
    const local = await prepareLocalWorkerStart({
      params: { from: 'coordinator', spec: 'test', terminal: 'term_1', setup: 'skip' },
      createsWorktree: false,
      runtime: fakeRuntime([])
    }).catch((err: unknown) => err)
    expect(local).toBeInstanceOf(OrchestrationError)
    if (local instanceof OrchestrationError) {
      expect(local.data).toMatchObject({
        nextSteps: expect.arrayContaining([
          expect.stringContaining(
            'remove --terminal and pass --worktree new-child or --worktree new-top-level with --agent <agent>'
          )
        ])
      })
    }

    let remote: unknown
    try {
      validateFederatedWorkerStartPlacement(
        { from: 'coordinator', spec: 'test', terminal: 'term_1', setup: 'skip' },
        false
      )
    } catch (err) {
      remote = err
    }
    expect(remote).toBeInstanceOf(OrchestrationError)
    if (remote instanceof OrchestrationError) {
      expect(remote.data).toMatchObject({
        nextSteps: expect.arrayContaining([
          expect.stringContaining(
            'remove --terminal and pass --worktree new-child or --worktree new-top-level with --repo <repo> and --agent <agent>'
          )
        ])
      })
    }
  })
})
