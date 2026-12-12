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

import { prepareLocalWorkerStart } from './worker-start-validation'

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

describe('worker-start creation flags on an existing worktree', () => {
  it('names each creation flag the caller passed', async () => {
    await expect(
      prepareLocalWorkerStart({
        params: {
          from: 'coordinator',
          spec: 'test',
          worktree: 'id:repo::feature',
          baseBranch: 'main',
          setup: 'run',
          agent: 'claude'
        },
        createsWorktree: false,
        runtime: fakeRuntime()
      })
    ).rejects.toMatchObject({
      code: 'invalid_argument',
      data: {
        offendingFlags: ['--base-branch', '--setup'],
        worktree: 'id:repo::feature',
        nextSteps: expect.arrayContaining([expect.stringContaining('Omit --base-branch, --setup')])
      }
    })
  })
})
