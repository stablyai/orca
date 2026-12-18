import { expect, it, onTestFinished, vi } from 'vitest'
import { createOrchestrationRpcHarness } from '../rpc/methods/orchestration/rpc-test-harness'
import { RpcDispatcher } from '../rpc/dispatcher'
import { AGENT_CONVERSATION_METHODS } from '../rpc/methods/agent-conversations/agent-conversation-methods'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { createQueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { CHAT } from './agent-conversation-send-wait-turns.test-fixture'

it('only the answering host can sleep an open session shortcut', async () => {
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
  await current.host.setSessionTabVisibility(CHAT, true)
  const dispatcher = new RpcDispatcher({ runtime, methods: AGENT_CONVERSATION_METHODS })
  const locate = async () =>
    dispatcher.dispatch({
      id: 'locate',
      authToken: 'test-token',
      method: 'agent.show',
      params: { id: `orca_session_id:${CHAT}`, locateOnly: true }
    })
  const worktreeId = 'workspace-1'
  let sleepingHost = 'runtime:other'
  vi.spyOn(runtime, 'isWorktreeTerminalSleepHeld').mockImplementation(
    (id, host) => id === worktreeId && (host === undefined || host === sleepingHost)
  )
  expect(await locate()).toMatchObject({ ok: true, result: { openPane: { worktreeId } } })
  sleepingHost = 'local'
  expect(await locate()).toMatchObject({ ok: true, result: { openPane: null } })
})
