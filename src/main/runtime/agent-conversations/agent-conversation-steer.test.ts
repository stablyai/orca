// `agent steer` joins only the running turn: it never cancels, queues or starts one.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentSendResult } from '../../../shared/agent-conversations/agent-conversation-contracts'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { readTestHostJournal } from '../../native-chat/agent-session-journal/journal-observation.test-support'
import { createOrchestrationRpcHarness } from '../rpc/methods/orchestration/rpc-test-harness'
import { RpcDispatcher } from '../rpc/dispatcher'
import { AGENT_CONVERSATION_METHODS } from '../rpc/methods/agent-conversations/agent-conversation-methods'
import { CHAT, liveTurn, writeTurn } from './agent-conversation-send-wait-turns.test-fixture'

const h = createOrchestrationRpcHarness()
let rig: QueuedMessageTestRig | undefined
let directory: string | undefined

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  rig = undefined
  h.cleanup()
  if (directory) {
    rmSync(directory, { recursive: true, force: true })
    directory = undefined
  }
  vi.restoreAllMocks()
})

async function start(agent: 'codex' | 'claude' = 'codex') {
  directory = mkdtempSync(join(tmpdir(), 'orca-agent-steer-'))
  const current = await createQueuedMessageTestRig({
    sessionId: CHAT,
    ...(agent === 'claude' ? { agent } : {})
  })
  rig = current
  setStructuredAgentSessionHost(current.host)
  const state = h.setup(false, null, join(directory, 'orchestration.sqlite'))
  vi.spyOn(state.runtime.bots, 'list').mockReturnValue([])
  vi.spyOn(state.runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)
  const dispatcher = new RpcDispatcher({
    runtime: state.runtime,
    methods: AGENT_CONVERSATION_METHODS
  })
  const call = async (method: string, requestId: string, text: string, callerId?: string) => {
    const response = await dispatcher.dispatch({
      id: `rpc-${requestId}-${text}`,
      authToken: 'test-token',
      method,
      params: { id: `orca_session_id:${CHAT}`, text },
      orchestrationRequestId: requestId,
      ...(callerId ? { orchestrationCompatibilityEvidence: { agentSessionId: callerId } } : {})
    })
    if (!response.ok) {
      return { status: 'error' as const, code: response.error.code }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: both methods answer a send result
    return response.result as AgentSendResult
  }
  const inputs = async () => (await readTestHostJournal(current.host, CHAT)).submissions.length
  return { rig: current, call, inputs, db: state.db }
}

const REQUEST_A = '0d6f3f0e-6b0d-4b8e-9d4c-3f2a1b0c9d8e'
const REQUEST_B = '1e7a4a1f-7c1e-4c9f-8e5d-4a3b2c1d0e9f'
const REQUEST_C = '2f8b5b20-8d2f-4da0-9f6e-5b4c3d2e1fa0'

it.each(['codex', 'claude'] as const)(
  'steers the running %s turn without cancelling it, while a queued send waits',
  async (agent) => {
    const { rig: current, call, inputs } = await start(agent)

    expect(await call('agent.steer', REQUEST_C, 'too early')).toEqual({
      status: 'error',
      code: 'agent_steer_not_running'
    })
    expect(current.dispatch).not.toHaveBeenCalled()

    await liveTurn(current, 'live-turn')
    expect(await call('agent.send', REQUEST_B, 'later')).toMatchObject({
      receipt: { delivery: 'admitted_queued' }
    })
    const steered = await call('agent.steer', REQUEST_A, 'also this')
    expect(steered).toMatchObject({ receipt: { delivery: 'admitted_submitted' } })
    await eventually(() => expect(current.dispatch).toHaveBeenCalledTimes(2))

    expect(current.dispatch.mock.calls[1]![0]).toMatchObject({ liveTurnId: 'live-turn' })
    expect(await call('agent.steer', REQUEST_A, 'also this')).toMatchObject({
      mutation: { replayed: true }
    })
    expect(await inputs()).toBe(2)
    expect(await current.drafts()).toHaveLength(1)
    expect(current.cancelTurn).not.toHaveBeenCalled()
    expect(current.interruptTurn).not.toHaveBeenCalled()
    expect((await current.host.currentWork(CHAT))?.activeTurnId()).toBe('live-turn')
  }
)

it('starts no turn when the steered one ends before the message is admitted', async () => {
  const { rig: current, call, inputs } = await start()
  const opener = await liveTurn(current, 'live-turn')
  const send = current.host.send
  vi.spyOn(current.host, 'send').mockImplementation(async (caller, params) => {
    await writeTurn(current, opener, 'live-turn', 'completed', 'success')
    return send(caller, params)
  })

  expect(await call('agent.steer', REQUEST_A, 'too late')).toMatchObject({ status: 'refused' })
  expect(await inputs()).toBe(1)
  expect(await current.drafts()).toEqual([])
  expect(current.dispatch).toHaveBeenCalledTimes(1)
})

it("shows a chat's steer as that chat's and a shell's as the person's, with no Task", async () => {
  const { rig: current, call, db } = await start()
  await liveTurn(current, 'live-turn')

  await call('agent.steer', REQUEST_A, 'from a chat', CHAT)
  await call('agent.steer', REQUEST_B, 'from a shell')
  await call('agent.send', REQUEST_C, 'sent from a chat', CHAT)

  // A steer takes its place in the transcript at delivery, after its call has answered.
  await vi.waitFor(async () => {
    const journal = await readTestHostJournal(current.host, CHAT)
    const senders = journal.items.flatMap(({ body }) =>
      body.kind === 'message' && body.role === 'user'
        ? [body.from?.senders.map((sender) => sender.party.orcaSessionId) ?? 'person']
        : []
    )
    expect(senders).toEqual(['person', [CHAT], 'person'])
  })
  expect((await current.drafts()).length).toBe(1)
  expect(db.listTasks()).toEqual([])
  expect(db.db.prepare('SELECT COUNT(*) AS n FROM dispatch_contexts').get()).toEqual({ n: 0 })
})

it('refuses an agent that could only take the message by cancelling its prompt', async () => {
  const { rig: current, call, inputs } = await start()
  await liveTurn(current, 'live-turn')
  current.adapter.steeringMode = () => 'queue'

  expect(await call('agent.steer', REQUEST_A, 'no')).toEqual({
    status: 'error',
    code: 'agent_steer_unsupported'
  })
  expect(await inputs()).toBe(1)
  expect(await current.drafts()).toEqual([])
})

it('joins the running turn after the chat settings changed mid-turn', async () => {
  const { rig: current, call } = await start()
  await liveTurn(current, 'live-turn')
  vi.spyOn(current.host.deps.adapter, 'captureMessageSteeringInputs').mockReturnValue({
    kind: 'codex',
    compiler: {
      active: { model: 'running' },
      activeInput: { model: 'running' },
      defaults: { model: 'picked-mid-turn' }
    }
  })

  await call('agent.steer', REQUEST_A, 'still this turn')

  await eventually(() => expect(current.dispatch).toHaveBeenCalledTimes(2))
  expect(current.dispatch.mock.calls[1]![0]).toMatchObject({ liveTurnId: 'live-turn' })
})

it('never keeps a steer for later when the host restarts before handing it over', async () => {
  const { rig: current, call } = await start()
  await liveTurn(current, 'live-turn')
  const session = current.host.collaboratorsForTests().sessions.get(CHAT)!
  // Holds the handover, so the restart finds the steer admitted and unhanded.
  vi.spyOn(session.journal.reads, 'messageOptions').mockReturnValue(new Promise(() => {}))
  await call('agent.steer', REQUEST_A, 'this turn only')

  await current.host.flushAllStreamedEvents()
  current.crashRestartHostProcess()

  await eventually(async () => {
    await current.host.history({ sessionId: CHAT, direction: 'tail' })
    const { submissions } = await readTestHostJournal(current.host, CHAT)
    expect(submissions.at(-1)).toMatchObject({ dispatchState: 'rejected' })
  })
  expect(await current.drafts()).toEqual([])
})
