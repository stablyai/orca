import { describe, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { isAgentSessionCreateAdmissionRefusal } from '../../../../shared/agent-session/failures/agent-session-definitive-refusal'
import { isAgentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { assertCliConversationWritersExited } from './structured-agent-cli-writers'

function makeCliRow(overrides: Partial<AgentStatusIpcPayload> = {}): AgentStatusIpcPayload {
  return {
    paneKey: 'tab-1:leaf-1',
    tabId: 'tab-1',
    worktreeId: 'wt-1',
    connectionId: null,
    state: 'working',
    stateStartedAt: 1,
    prompt: 'Fix issue',
    receivedAt: 1,
    agentType: 'antigravity',
    providerSession: { key: 'session_id', id: 'conv-1' },
    ...overrides
  }
}

describe('assertCliConversationWritersExited', () => {
  it('refuses with workerTaskOpen when a closing pane holds an active orchestration Dispatch', async () => {
    const presence = vi.fn(async () => 'live' as const)
    const error = await assertCliConversationWritersExited(
      {
        rows: () => [makeCliRow()],
        observation: () => ({
          topology: 'pane-owned',
          presence,
          current: () => true
        }),
        activeDispatchResolver: () => (paneKey) => paneKey === 'tab-1:leaf-1'
      },
      'antigravity',
      'conv-1',
      ['tab-1:leaf-1']
    ).catch((err: unknown) => err)

    expect(isAgentSessionRefusalError(error)).toBe(true)
    if (!isAgentSessionRefusalError(error)) {
      throw new Error('expected AgentSessionRefusalError')
    }
    expect(error.refusal).toMatchObject({
      code: 'agent_session_operation_invalid',
      details: { reason: 'workerTaskOpen' }
    })
    expect(isAgentSessionCreateAdmissionRefusal(error.refusal)).toBe(true)
    expect(presence).not.toHaveBeenCalled()
  })

  it('refuses with workerTaskOpen even when closing a split tab whose sibling pane holds an active Dispatch', async () => {
    const error = await assertCliConversationWritersExited(
      {
        rows: () => [makeCliRow({ paneKey: 'tab-1:leaf-1' })],
        observation: () => ({
          topology: 'pane-owned',
          presence: async () => 'live',
          current: () => true
        }),
        activeDispatchResolver: () => (paneKey) => paneKey === 'tab-1:leaf-worker'
      },
      'antigravity',
      'conv-1',
      ['tab-1:leaf-1', 'tab-1:leaf-worker']
    ).catch((err: unknown) => err)

    expect(isAgentSessionRefusalError(error)).toBe(true)
    expect(isAgentSessionRefusalError(error) ? error.refusal : null).toMatchObject({
      code: 'agent_session_operation_invalid',
      details: { reason: 'workerTaskOpen' }
    })
  })

  it('refuses with workerTaskOpen when a non-closing terminal row for the conversation holds an active Dispatch', async () => {
    const error = await assertCliConversationWritersExited(
      {
        rows: () => [makeCliRow()],
        observation: () => null,
        activeDispatchResolver: () => (paneKey) => paneKey === 'tab-1:leaf-1'
      },
      'antigravity',
      'conv-1'
    ).catch((err: unknown) => err)

    expect(isAgentSessionRefusalError(error)).toBe(true)
    expect(isAgentSessionRefusalError(error) ? error.refusal : null).toMatchObject({
      code: 'agent_session_operation_invalid',
      details: { reason: 'workerTaskOpen' }
    })
  })

  it('admits continuation when the closing pane has no active Dispatch', async () => {
    await expect(
      assertCliConversationWritersExited(
        {
          rows: () => [makeCliRow()],
          observation: () => ({
            topology: 'pane-owned',
            presence: async () => 'live',
            current: () => true
          }),
          activeDispatchResolver: () => () => false
        },
        'antigravity',
        'conv-1',
        ['tab-1:leaf-1']
      )
    ).resolves.toBeUndefined()
  })

  it('ignores structured host rows when checking active terminal dispatches', async () => {
    await expect(
      assertCliConversationWritersExited(
        {
          rows: () => [makeCliRow({ structuredHost: 'owned' })],
          observation: () => null,
          activeDispatchResolver: () => () => true
        },
        'antigravity',
        'conv-1'
      )
    ).resolves.toBeUndefined()
  })
})
