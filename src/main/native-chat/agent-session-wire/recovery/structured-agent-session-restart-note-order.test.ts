import { afterEach, expect, it, vi } from 'vitest'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import {
  agentSessionRefusedModelHiddenRows,
  agentSessionRefusedModels
} from '#shared/agent-session/failures/agent-session-refused-models'
import { isStructuredAgentSessionStartFailureRow } from '#shared/agent-session/failures/structured-agent-session-start-failure-row-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { readTestJournalSnapshot } from '../../agent-session-journal/chat-reads/journal-observation.test-support'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as threadId
} from '../host/testing/structured-agent-session-host-test-data.test-fixture'
import { createStructuredAgentSessionLogger } from '../host/structured-agent-session-logger'
import { recordStructuredAgentSessionShutdownCut } from '../termination/structured-agent-session-orca-stop-row'
import {
  eventually,
  type RigSendOptions
} from '../host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendFailedTurn } from '../host/testing/structured-agent-session-usage-limited-turn.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../host/testing/structured-agent-session-queued-message-rig.test-fixture'

let rig: QueuedMessageTestRig | undefined
afterEach(() => rig?.dispose())

const rowTexts = async (current: QueuedMessageTestRig) =>
  (await readTestJournalSnapshot(current.journal())).items.flatMap(({ body }) =>
    body.kind === 'status'
      ? [body.text]
      : body.kind === 'message' && body.role === 'assistant'
        ? body.blocks.map((block) => (block.type === 'text' ? block.text : block.type))
        : []
  )

async function interruptedChat(options?: Parameters<typeof createQueuedMessageTestRig>[0]) {
  rig = await createQueuedMessageTestRig({ ...options, restartable: true })
  const sent = await rig.workingSend()
  const turn = { provider: 'codex' as const, threadId, turnId: 'cut', ordinal: 0 }
  rig.providerEvents().appendItem(
    turn,
    {
      kind: 'turn',
      turnId: 'cut',
      userItemId: agentJournalSubmissionKey(sent),
      state: 'interrupted',
      startedAt: HOST_TEST_NOW,
      completedAt: HOST_TEST_NOW
    },
    { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await rig.settleAccepted(sent, 'cut')
  await rig.store.setSessionTabVisibility(SESSION, true)
  const { runtimeFence: fence } = rig.store.requireWritableRecord(SESSION).lease
  await recordStructuredAgentSessionShutdownCut({
    journal: rig.journal(),
    sessionId: SESSION,
    fence,
    rowFence: fence,
    generation: 'quit',
    turnItemId: agentJournalItemKey(turn),
    trigger: 'quit',
    logger: createStructuredAgentSessionLogger()
  })
  await rig.crashRestartHostFromDisk()
  await rig.host.conversation(SESSION)
  const cut = await rig.journal().reads.orcaStopCut()
  if (!cut) {
    throw new Error('the chat was not cut')
  }
  return { current: rig, cut }
}

const refusal = agentSessionFailureWords(agentSessionFailureFact('providerRejected'), {
  surface: 'rejection'
})

it.each([
  [
    'accepted',
    'Orca asked this agent to continue after a restart. Your own prompt was not re-sent.'
  ],
  [
    'rejected',
    "Orca couldn't continue this chat after the restart. Send a message to continue it."
  ],
  [
    'unknown',
    "Orca asked this agent to continue after the restart but couldn't confirm it did. Check its latest reply before sending another message."
  ]
] as const)('saves one %s note above everything the agent already did', async (state, note) => {
  const { current, cut } = await interruptedChat()
  current.dispatch.mockImplementationOnce(async () => {
    const identity = { provider: 'codex' as const, threadId, turnId: 'next', ordinal: 1 }
    await current.journal().appendItem(
      identity,
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'first output' }] },
      {
        fence: current.store.requireWritableRecord(SESSION).lease.runtimeFence,
        turnScope: AGENT_JOURNAL_THREAD_SCOPE
      }
    )
    return state === 'accepted'
      ? { state, providerIdentity: { ...identity, ordinal: 0 } }
      : state === 'rejected'
        ? { state, ...refusal }
        : { state, reason: 'the reply was lost' }
  })
  await current.host.restartResume.continueInterrupted(SESSION, cut.turnItemId)
  await eventually(async () => {
    const texts = await rowTexts(current)
    expect(texts.filter((text) => text.startsWith('Orca ') || text === 'first output')).toEqual([
      note,
      'first output'
    ])
  })
})

it('never claims the agent was asked when Orca died before handing the message over', async () => {
  const { current, cut } = await interruptedChat()
  const handingOver = Promise.withResolvers<void>()
  current.dispatch.mockImplementationOnce(() => {
    handingOver.resolve()
    return new Promise(() => {})
  })
  await current.host.restartResume.continueInterrupted(SESSION, cut.turnItemId)
  await handingOver.promise
  await current.crashRestartHostFromDisk()
  await current.host.conversation(SESSION)
  expect((await rowTexts(current)).filter((text) => text.startsWith('Orca '))).toEqual([])
})

it('keeps no callback for a continuation whose start failed', async () => {
  const { current, cut } = await interruptedChat()
  const set = vi.spyOn(Map.prototype, 'set')
  try {
    current.failNextStart(new Error('the agent could not start'))
    await current.host.restartResume.continueInterrupted(SESSION, cut.turnItemId)
    await eventually(async () => {
      const { items } = await readTestJournalSnapshot(current.journal())
      expect(items.some(({ itemId }) => isStructuredAgentSessionStartFailureRow(itemId))).toBe(true)
    })
    await eventually(() => {
      const kept = set.mock.calls.filter(([key, value], call) => {
        const map: unknown = set.mock.contexts[call]
        return (
          /^\d{13}-[0-9a-f]{32}$/.test(String(key)) &&
          typeof value === 'function' &&
          map instanceof Map &&
          map.get(key) === value
        )
      })
      expect(kept).toHaveLength(0)
    })
  } finally {
    set.mockRestore()
  }
})

const updated = Promise.resolve({ ok: true as const, version: '2.1.280' })

async function chatWithRefusedModel(agent: 'claude' | 'codex' = 'claude') {
  const current = (rig = await createQueuedMessageTestRig({
    ...(agent === 'claude' ? { agent } : {}),
    restartable: true,
    probeOwner: async () => ({ outcome: 'pid-absent' })
  }))
  await current.host.tabs.setSessionTabVisibility(SESSION, true)
  const sent = await current.workingSend()
  await current.settleAccepted(sent, 'refused')
  await appendFailedTurn(
    current.journal(),
    {
      fence: current.store.requireWritableRecord(SESSION).lease.runtimeFence,
      name: 'refused',
      userItemId: agentJournalSubmissionKey(sent)
    },
    agentSessionFailureFact('modelUnavailable', {
      cliTooOld: { model: 'Opus 5.5', agent, minVersion: '2.1.280' }
    })
  )
  return {
    current,
    before: await rowTexts(current),
    dispatched: current.dispatch.mock.calls.length
  }
}

it.each([
  ['accepted', 'The agent was asked to continue.'],
  ['rejected', "This chat couldn't continue. Send a message to continue it."],
  [
    'unknown',
    "This agent was asked to continue after the update, but there's no confirmation that it did. Check its latest reply before sending another message."
  ]
] as const)('after an update, saves only the %s line, above the reply', async (state, note) => {
  const { current, before } = await chatWithRefusedModel()
  const waiting = async () => {
    const { items, submissions } = await readTestJournalSnapshot(current.journal())
    return agentSessionRefusedModels(items, submissions).waiting
  }
  expect(await waiting()).not.toHaveProperty('goingOn')
  current.dispatch.mockImplementationOnce(async () => {
    expect(await rowTexts(current)).toEqual(before)
    // Clients hold "Waiting for Claude…" on this, so it can't stand above a line still to come.
    expect(await waiting()).toMatchObject({ goingOn: true })
    await current.journal().appendItem(
      { provider: 'claude', sessionId: threadId, uuid: 'reply' },
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'first output' }] },
      {
        fence: current.store.requireWritableRecord(SESSION).lease.runtimeFence,
        turnScope: AGENT_JOURNAL_THREAD_SCOPE
      }
    )
    return state === 'accepted'
      ? { state, providerIdentity: { provider: 'claude', sessionId: threadId, uuid: 'asked' } }
      : state === 'rejected'
        ? { state, ...refusal }
        : { state, reason: 'the reply was lost' }
  })
  await current.host.restartResume.continueAfterClaudeUpdate(SESSION, updated)
  expect(await rowTexts(current)).toEqual([...before, note, 'first output'])
  expect(await waiting()).toBeNull()
})

it('adds no failure when the person stops the request to go on after an update', async () => {
  const { current, before } = await chatWithRefusedModel()
  let stopped: ReturnType<typeof current.stop> | undefined
  current.dispatch.mockImplementationOnce(async () => {
    stopped = current.stop()
    return {
      state: 'rejected',
      ...agentSessionFailureWords(agentSessionFailureFact('cancelled'), { surface: 'rejection' })
    }
  })
  await current.host.restartResume.continueAfterClaudeUpdate(SESSION, updated)
  expect(await stopped).toMatchObject({ ok: true })
  const { items, submissions } = await readTestJournalSnapshot(current.journal())
  expect(submissions.at(-1)?.reason).toBe('provider_cancelled_before_start')
  expect(await rowTexts(current)).toEqual([...before, 'Cancellation requested.'])
  expect(agentSessionRefusedModels(items, submissions).waiting).toBeNull()
})

it('claims nothing after an update when Orca died before handing the request over', async () => {
  const { current, before } = await chatWithRefusedModel()
  const handingOver = Promise.withResolvers<void>()
  current.dispatch.mockImplementationOnce(() => {
    handingOver.resolve()
    return new Promise(() => {})
  })
  void current.host.restartResume.continueAfterClaudeUpdate(SESSION, updated)
  await handingOver.promise
  await current.crashRestartHostFromDisk()
  await current.host.conversation(SESSION)
  expect(await rowTexts(current)).toEqual(before)
  const { items, submissions } = await readTestJournalSnapshot(current.journal())
  expect(agentSessionRefusedModels(items, submissions).waiting).toBeNull()
})

it('leaves only the reason when the updated Claude cannot start', async () => {
  const { current, before } = await chatWithRefusedModel()
  await current.crashRestartHostFromDisk()
  await current.host.conversation(SESSION)
  current.failNextStart(new Error('the agent could not start'))
  await current.host.restartResume.continueAfterClaudeUpdate(SESSION, updated)
  const { items, submissions } = await readTestJournalSnapshot(current.journal())
  expect(
    items.filter(({ itemId }) => isStructuredAgentSessionStartFailureRow(itemId))
  ).toHaveLength(1)
  expect(await rowTexts(current)).toHaveLength(before.length + 1)
  expect(agentSessionRefusedModels(items, submissions).waiting).toBeNull()
})

it.each(['a Codex chat', 'a Claude chat whose command still runs'])(
  'does not go on after a Claude update in %s',
  async (chat) => {
    const { current, before, dispatched } = await chatWithRefusedModel(
      chat === 'a Codex chat' ? 'codex' : 'claude'
    )
    if (chat !== 'a Codex chat') {
      current.host.publishChildWorkEvidence(SESSION, [
        {
          type: 'live',
          observedAt: 1,
          child: {
            handle: { idKind: 'task_id', id: 'command' },
            kind: 'command',
            residency: 'background',
            state: 'working',
            stoppable: true
          }
        }
      ])
    }
    await current.host.restartResume.continueAfterClaudeUpdate(SESSION, updated)
    expect(current.dispatch.mock.calls).toHaveLength(dispatched)
    expect(await rowTexts(current)).toEqual(before)
  }
)

const tooOldRefusal = {
  state: 'rejected' as const,
  ...agentSessionFailureWords(
    agentSessionFailureFact('modelUnavailable', {
      cliTooOld: { model: 'Opus 5.5', agent: 'claude', minVersion: '2.1.280' }
    }),
    { surface: 'rejection' }
  )
}

const refusingClaude = {
  agent: 'claude' as const,
  probeOwner: async () => ({ outcome: 'pid-absent' as const })
}

async function refusedRows(current: QueuedMessageTestRig) {
  await eventually(async () =>
    expect(
      (await readTestJournalSnapshot(current.journal())).submissions.at(-1)?.dispatchState
    ).toBe('rejected')
  )
  const { items, submissions } = await readTestJournalSnapshot(current.journal())
  const refused = agentSessionRefusedModels(items, submissions)
  const hidden = agentSessionRefusedModelHiddenRows(refused)
  const reasons = items.filter(({ itemId }) => isStructuredAgentSessionStartFailureRow(itemId))
  return {
    shown: reasons
      .filter(({ itemId }) => !hidden.includes(itemId))
      .map(({ body }) => (body.kind === 'status' ? body.text : body.kind)),
    waitsOnReason: refused.waiting?.rowId === reasons[0]?.itemId,
    sendsAgain: refused.waiting?.clientMessageId !== undefined
  }
}

const reasonShown = {
  shown: ['Opus 5.5 requires Claude Code 2.1.280 or later.'],
  waitsOnReason: true,
  sendsAgain: false
}

it('keeps the reason a request to go on was refused, which no message row shows', async () => {
  const { current, cut } = await interruptedChat(refusingClaude)
  current.dispatch.mockImplementationOnce(async () => tooOldRefusal)
  await current.host.restartResume.continueInterrupted(SESSION, cut.turnItemId)
  expect(await refusedRows(current)).toEqual(reasonShown)
})

const hostMessages: [string, RigSendOptions][] = [
  ['an automation run', { origin: 'automation-run' }],
  ['a message from another agent', { from: { kind: 'agent', senders: [], orchestration: null } }],
  ['a connector message', { origin: 'connector' }]
]

it.each(hostMessages)(
  'keeps the reason for %s, which the host never sends again',
  async (_, fields) => {
    const current = (rig = await createQueuedMessageTestRig({
      ...refusingClaude,
      restartable: true
    }))
    await current.host.tabs.setSessionTabVisibility(SESSION, true)
    await current.settleAccepted(await current.workingSend(), 'one')
    current.dispatch.mockImplementationOnce(async () => tooOldRefusal)
    const { id } = current.send('Check the tests', undefined, { internal: true, ...fields })
    expect(await refusedRows(current)).toEqual(reasonShown)

    const before = current.dispatch.mock.calls.length
    await current.host.restartResume.continueAfterClaudeUpdate(SESSION, updated, id)
    expect(current.dispatch.mock.calls).toHaveLength(before)
  }
)
