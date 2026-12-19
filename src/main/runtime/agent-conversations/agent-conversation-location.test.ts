import { expect, it, onTestFinished, vi } from 'vitest'
import { createOrchestrationRpcHarness } from '../rpc/methods/orchestration/rpc-test-harness'
import { RpcDispatcher } from '../rpc/dispatcher'
import { AGENT_CONVERSATION_METHODS } from '../rpc/methods/agent-conversations/agent-conversation-methods'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { createQueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { testOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { CHAT } from './agent-conversation-send-wait-turns.test-fixture'

const worktreeId = 'workspace-1'

async function setup() {
  const h = createOrchestrationRpcHarness()
  const { runtime } = h.setup(false)
  const current = await createQueuedMessageTestRig({ sessionId: CHAT })
  setStructuredAgentSessionHost(current.host)
  onTestFinished(async () => {
    setStructuredAgentSessionHost(null)
    await current.dispose()
    h.cleanup()
    vi.restoreAllMocks()
  })
  vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)
  const dispatcher = new RpcDispatcher({ runtime, methods: AGENT_CONVERSATION_METHODS })
  const locate = (id: string) =>
    dispatcher.dispatch({
      id: 'locate',
      authToken: 'test-token',
      method: 'agent.show',
      params: { id: `orca_session_id:${id}`, locateOnly: true }
    })
  const sleep = { host: 'local' }
  vi.spyOn(runtime, 'isWorktreeTerminalSleepHeld').mockImplementation(
    (id, host) => id === worktreeId && (host === undefined || host === sleep.host)
  )
  return { runtime, current, locate, sleep }
}

const open = { ok: true, result: { openPane: { worktreeId } } }
const refused = { ok: true, result: { openPane: null } }

it("follows a chat's own sleep mark, not its workspace's terminal hold", async () => {
  const { current, locate } = await setup()
  const { store } = current.host.deps
  await current.host.setSessionTabVisibility(CHAT, true)
  expect(await locate(CHAT)).toMatchObject(open)
  const running = vi.spyOn(current.host, 'agentRunning').mockReturnValue(false)
  const fence = store.getRecord(CHAT)!.lease.runtimeFence
  await store.updateRecord(CHAT, { kind: 'sleep', now: 1, fence })
  expect(await locate(CHAT)).toMatchObject(refused)
  running.mockReturnValue(true)
  expect(await locate(CHAT)).toMatchObject(open)
  running.mockReturnValue(false)
  await current.workingSend()
  expect(await locate(CHAT)).toMatchObject(open)
})

it('only the answering host can sleep an open terminal shortcut', async () => {
  const { runtime, locate, sleep } = await setup()
  const id = testOrcaSessionId('550e8400-e29b-41d4-a716-446655440000')
  const pane = { paneKey: 'tab:00000000-0000-4000-8000-000000000001', worktreeId }
  vi.spyOn(agentHookServer, 'isTerminalAgentId').mockResolvedValue(true)
  vi.spyOn(agentHookServer, 'terminalAgentPlaces').mockResolvedValue([pane])
  vi.spyOn(agentHookServer, 'getPublicStatusSnapshotForPane').mockReturnValue([
    {
      ...pane,
      state: 'done',
      prompt: '',
      orcaSessionId: id,
      connectionId: null,
      terminalHandle: 'term-a',
      receivedAt: 1,
      stateStartedAt: 1
    }
  ])
  vi.spyOn(runtime, 'getTerminalPtyIdForHandle').mockReturnValue('pty-a')
  sleep.host = 'runtime:other'
  expect(await locate(id)).toMatchObject(open)
  sleep.host = 'local'
  expect(await locate(id)).toMatchObject(refused)
})
