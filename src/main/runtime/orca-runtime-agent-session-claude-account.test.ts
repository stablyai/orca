import { describe, expect, it, vi } from 'vitest'
import type { RuntimeCreateAgentSessionRequest } from '#shared/agent-session/lifecycle/operations/agent-session-host-authority'
import { OrcaRuntimeService } from './orca-runtime'
import { partialRuntimeStore } from './construction/test-context/runtime-store-partial-fixture'

function operationId(): string {
  return `${Date.now()}-0123456789abcdef0123456789abcdef`
}

function request(
  clientOperationId: string,
  overrides: Partial<RuntimeCreateAgentSessionRequest> = {}
): RuntimeCreateAgentSessionRequest {
  return {
    clientOperationId,
    worktree: 'id:worktree-1',
    agent: 'codex',
    prompt: 'do the thing',
    presentation: 'background',
    ...overrides
  }
}

function terminal() {
  return {
    handle: 'term_operation',
    tabId: '11111111-1111-4111-8111-111111111111',
    paneKey: '11111111-1111-4111-8111-111111111111:22222222-2222-4222-8222-222222222222',
    ptyId: 'pty-operation',
    worktreeId: 'worktree-1',
    title: null,
    surface: 'background' as const
  }
}

function createRuntime() {
  const runtime = new OrcaRuntimeService(
    partialRuntimeStore({
      getSettings: () => ({
        disabledTuiAgents: [],
        agentCmdOverrides: {},
        agentDefaultArgs: {},
        agentDefaultEnv: {}
      })
    })
  )
  Object.assign(runtime.parts.catalog, {
    resolveTerminalWorkspaceLaunchScope: vi.fn(async () => ({
      id: 'worktree-1',
      path: '/tmp/worktree-1',
      connectionId: null
    }))
  })
  return runtime
}

describe('agent session operations with a Claude account', () => {
  it('refuses a changed Claude account under the same create operation', async () => {
    const runtime = createRuntime()
    const createTerminal = vi
      .spyOn(runtime.parts.launches, 'createTerminal')
      .mockResolvedValue(terminal())
    const id = operationId()
    await runtime.parts.launches.createAgentSession(
      request(id, { agent: 'claude', claudeAccountId: 'acct-1' })
    )
    await expect(
      runtime.parts.launches.createAgentSession(
        request(id, { agent: 'claude', claudeAccountId: 'acct-2' })
      )
    ).rejects.toThrow('agent_session_operation_conflict')
    expect(createTerminal).toHaveBeenCalledOnce()
  })

  it('keeps a Claude account off a non-Claude launch config on create and resume', async () => {
    const runtime = createRuntime()
    const createTerminal = vi
      .spyOn(runtime.parts.launches, 'createTerminal')
      .mockResolvedValue(terminal())
    await runtime.parts.launches.createAgentSession(
      request(operationId(), { claudeAccountId: 'acct-1' })
    )
    await runtime.parts.launches.ensureAgentSession({
      kind: 'explicit',
      worktree: 'id:worktree-1',
      agent: 'codex',
      providerSession: { key: 'session_id', id: 'provider-session-1' },
      claudeAccountId: 'acct-1'
    })
    expect(createTerminal).toHaveBeenCalledTimes(2)
    for (const call of createTerminal.mock.calls) {
      expect(call[1]?.launchConfig?.claudeAccountId).toBeUndefined()
      expect(call[1]?.launchClaudeAccountId).toBeUndefined()
    }
  })
})
