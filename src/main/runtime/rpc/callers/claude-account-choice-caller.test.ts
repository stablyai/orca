import { expect, it, vi } from 'vitest'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/agent-session-runtime-capabilities'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RpcCallerScope } from './rpc-caller-scope'
import { RpcDispatcher } from '../dispatcher'
import { REPO_METHODS } from '../methods/projects/repo'
import { STRUCTURED_AGENT_SESSION_METHODS } from '../methods/structured-sessions/structured-agent-session'

const REFUSAL = 'Only the owner of this computer can choose its Claude account.'
const claudeAccount = { kind: 'managed', accountId: 'a1' }
const teammate: RpcCallerScope = {
  kind: 'bot-share',
  botId: 'bot',
  accountId: 'alice',
  workspaceTier: true
}

function setUp() {
  const updateRepo = vi.fn(async () => ({ id: 'r1', path: '/r1' }))
  const dispatcher = new RpcDispatcher({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: refused calls stop before the runtime; repo.update calls only updateRepo.
    runtime: {
      getRuntimeId: () => 'runtime-test',
      parts: { layout: { answerLayoutWrite: (write: () => unknown) => write() } },
      updateRepo
    } as unknown as OrcaRuntimeService,
    methods: [...REPO_METHODS, ...STRUCTURED_AGENT_SESSION_METHODS]
  })
  const call = async (callerScope: RpcCallerScope, method: string, params: unknown) =>
    JSON.stringify(
      await dispatcher.dispatch(
        { id: '1', authToken: '', method, params },
        {
          callerScope,
          pairedDeviceId: 'd1',
          clientKind: 'runtime',
          clientCapabilities: [STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY]
        }
      )
    )
  return { call, updateRepo }
}

const create = {
  envelope: {
    sessionId: '00000000-0000-4000-8000-000000000001',
    clientOperationId: '00000000-0000-4000-8000-000000000002',
    expectedRuntimeFence: null,
    payloadFingerprint: 'a'.repeat(64)
  },
  worktree: 'id:w1',
  agent: 'claude'
}

it('keeps a teammate from choosing the Claude account of a new chat', async () => {
  const { call } = setUp()
  expect(await call(teammate, 'agentSession.create', { ...create, claudeAccount })).toContain(
    REFUSAL
  )
  const plain = await call(teammate, 'agentSession.create', create)
  expect(plain).not.toContain(REFUSAL)
  expect(plain).not.toContain('invalid_argument')
})

it('keeps a teammate from changing or clearing a project’s Claude account', async () => {
  const { call, updateRepo } = setUp()
  for (const choice of [claudeAccount, null]) {
    const params = { repo: 'id:r1', updates: { claudeAccount: choice } }
    expect(await call(teammate, 'repo.update', params)).toContain(REFUSAL)
  }
  expect(updateRepo).not.toHaveBeenCalled()

  await call(teammate, 'repo.update', { repo: 'id:r1', updates: { displayName: 'R' } })
  await call({ ...teammate, viewedBy: 'owner' }, 'repo.update', {
    repo: 'id:r1',
    updates: { claudeAccount }
  })
  expect(updateRepo).toHaveBeenCalledTimes(2)
})
