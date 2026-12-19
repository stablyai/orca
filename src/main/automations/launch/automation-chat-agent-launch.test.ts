import { describe, expect, it, vi } from 'vitest'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrchestrationError } from '../../runtime/orchestration/orchestration-error'
import {
  launchAutomationChatAgent,
  type AutomationChatLaunchRequest
} from './automation-chat-agent-launch'
import { AutomationRunLaunchError } from './automation-launch'
import { createAutomationLaunchGate } from './automation-launch-gate'

const launchAgentOnHost = vi.hoisted(() => vi.fn())
vi.mock('../../runtime/rpc/methods/agent-launch/agent-launch', () => ({ launchAgentOnHost }))

const DISABLED = 'Agent opencode is disabled. Choose an enabled agent.'

function launch(
  overrides: Partial<AutomationChatLaunchRequest['automation']> = {},
  gate = createAutomationLaunchGate(() => true)
) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a refused launch reads only the run receipt store, which fails here.
  const runtime = {
    openAgentSessionRecordStore: () => Promise.reject(new Error('no store'))
  } as unknown as OrcaRuntimeService
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a fresh existing-workspace launch reads only these fields before launchAgentOnHost.
  const request = {
    automation: {
      id: 'auto-1',
      agentId: 'opencode',
      prompt: 'hi',
      workspaceMode: 'existing',
      workspaceId: 'wt-1',
      ...overrides
    },
    run: { id: 'run-1', title: 'Run', scheduledFor: 0, createdAt: 0 },
    target: { repo: { id: 'repo-1' } },
    runs: overrides.reuseSession
      ? [{ id: 'previous', automationId: 'auto-1', sessionKind: 'chat', chatSessionId: 'prior' }]
      : [],
    gate
  } as unknown as AutomationChatLaunchRequest
  return launchAutomationChatAgent(runtime, request)
}

describe('launchAutomationChatAgent', () => {
  it.each([false, true])(
    'refuses explicit DSH Auto before prompt delivery (reuse %s)',
    async (reuseSession) => {
      const gate = createAutomationLaunchGate(() => true)
      const result = launch(
        {
          agentId: 'dsh',
          reuseSession,
          ...(reuseSession
            ? {
                launchPreferences: { permissionMode: 'ask' },
                launchSetup: { launchPreferences: { permissionMode: 'auto' } }
              }
            : { launchPreferences: { permissionMode: 'auto' } })
        },
        gate
      )
      await expect(result).rejects.toBeInstanceOf(AutomationRunLaunchError)
      await expect(result).rejects.toMatchObject({
        message: expect.stringContaining('Auto Review'),
        target: undefined
      })
      expect(gate.accepted()).toBeNull()
    }
  )

  it.each([
    ['refused', new OrchestrationError('agent_unconfigured', DISABLED)],
    ['replayed', Object.assign(new Error(DISABLED), { code: 'agent_unconfigured' })]
  ])('keeps a %s disabled-agent refusal in its own words', async (_, refusal) => {
    launchAgentOnHost.mockRejectedValueOnce(refusal)
    await expect(launch()).rejects.toThrow(DISABLED)
  })
})
