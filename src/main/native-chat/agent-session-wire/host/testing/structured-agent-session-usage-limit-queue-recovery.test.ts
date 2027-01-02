import { acpLaunchSpecFor } from '../../../../agent-acp/acp-launch-registry'
import { acpStructuredAgentDefinition } from '../../../../acp/session/acp-structured-agent-definitions'
import { structuredAgentsDeclaringNothing } from '../../providers/testing/structured-agent-session-adapter-router.test-fixture'
import { expect, it, onTestFinished, vi } from 'vitest'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { OrcaRuntimeService } from '../../../../runtime/orca-runtime'
import { OrchestrationDb } from '../../../../runtime/orchestration/db/orchestration-db'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestMessage,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  eventually,
  type RigSendOptions
} from './structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  appendRunningTurn,
  appendUsageLimitedTurn
} from './structured-agent-session-usage-limited-turn.test-fixture'
import {
  completeContinue,
  LIMITED,
  publishedQueue,
  queueActions,
  reading,
  relaunchedChat,
  RESET
} from './structured-agent-session-usage-limit-relaunched-chat.test-fixture'
import { projectQueuedMessageCards } from '#shared/agent-session/view/structured-agent-session-queued-cards'
import {
  clearAllTakes,
  queuedMessageWithEdit
} from '#shared/native-chat/input/queued-messages/queued-message-edit'
import {
  createQueueBatchCardSource,
  queueBatchOffer
} from '#shared/agent-session/view/structured-agent-session-queue-batch'
import type { AgentSessionQueuedMessage } from '#shared/agent-session/requests/agent-session-queued-message-wire'
import { usageLimitRefusal } from '../../delivery/structured-agent-session-queued-gate'
import {
  queueBatchSourceList,
  readQueuePublication,
  structuredQueueSendGate
} from '../../delivery/structured-agent-session-queued-publication'

it('resumes on fresh quota after a relaunch and delivers the mail held behind the failed turn', async () => {
  const { current, fence, journal, pass, rest } = await relaunchedChat()
  const mail = await current.send('check the build', 'queue-if-active', {
    internal: true,
    from: { kind: 'agent', senders: [], orchestration: null }
  }).result
  if (!mail.ok || !('queued' in mail.value)) {
    throw new Error('Expected mail to queue behind the failed turn')
  }
  const card = mail.value.queued.messageId
  expect(await current.queuePause()).toBeNull()
  await rest()
  expect(await pass(5_000, reading(0, NOW + 5_000))).toEqual([])
  const sent = await pass(20_000, reading(0, NOW + 20_000))
  expect(sent).toHaveLength(1)
  const id = sent[0]!.clientMessageId
  await eventually(async () => expect((await current.submission(id))?.handedOverAt).toBeDefined())
  expect(await current.handoff(card)).toBeUndefined()
  await completeContinue({ current, journal, fence }, id, NOW + 20_000)
  await eventually(async () => expect((await current.handoff(card))?.handedOverAt).toBeDefined())
})

it.each(['codex', 'claude'] as const)(
  'keeps a %s message written behind the turn in order when the limit reaches the host first',
  async (agent) => {
    const current = await createQueuedMessageTestRig(agent === 'claude' ? { agent } : {})
    onTestFinished(() => current.dispose())
    const working = await current.workingSend()
    await current.settleAccepted(working, 'limited')
    const { journal } = await current.host.conversation(SESSION)
    const turn = {
      fence: current.store.getRecord(SESSION)!.lease.runtimeFence,
      name: 'limited',
      userItemId: agentJournalSubmissionKey(working)
    }
    await appendRunningTurn(journal, turn)
    const waiting = { writtenBehindTurn: true as const }
    const first = current.send('first', 'queue-if-active', waiting)
    expect(await first.result).toMatchObject({ ok: true, value: { queued: {} } })
    await appendUsageLimitedTurn(journal, { ...turn, resetsAt: RESET })

    const second = current.send('second', 'queue-if-active', waiting)
    expect(await second.result).toMatchObject({ ok: true, value: { queued: {} } })
    expect((await current.drafts()).map(({ messageId }) => messageId)).toEqual([
      first.id,
      second.id
    ])

    const typedAfter = current.send('typed after the limit', 'queue-if-active')
    expect(await typedAfter.result).toMatchObject({ ok: true, value: { submission: {} } })
  }
)

it('refuses every queued send before the reset, then one Send frees the rest', async () => {
  const chat = await relaunchedChat()
  const { current, fence, journal, pass, setEnabled } = chat
  const actions = queueActions(chat)
  setEnabled(false)
  const first = await actions.queue('first')
  const second = await actions.queue('second')
  await pass(5_000, null)
  expect(await current.queuePause()).toBeNull()
  expect(await actions.send(first)).toBe(LIMITED)
  expect(await actions.sendAll()).toBe(LIMITED)
  expect(await actions.resume()).toBe(LIMITED)

  await pass(60_000, null)
  expect(await current.queuePause()).toBeNull()
  expect(await actions.send(first)).toBe('done')
  await eventually(async () => expect((await current.handoff(first))?.handedOverAt).toBeDefined())
  expect(await current.handoff(second)).toBeUndefined()
  const id = await current.handoffId(first)
  await current.settleAccepted(id, 'freed')
  await journal.appendItem(
    { provider: 'codex', threadId: THREAD, turnId: 'freed', ordinal: 0 },
    {
      kind: 'turn',
      turnId: 'freed',
      userItemId: agentJournalSubmissionKey(id),
      state: 'completed',
      outcome: 'success',
      startedAt: NOW + 60_000,
      completedAt: NOW + 60_000
    },
    { fence: fence(), turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await eventually(async () => expect((await current.handoff(second))?.handedOverAt).toBeDefined())
})

it('frees queued sends before the reset once the switched account has room', async () => {
  const chat = await relaunchedChat()
  const actions = queueActions(chat)
  chat.setEnabled(false)
  const card = await actions.queue('first')
  await chat.pass(5_000, null)
  expect(await actions.send(card)).toBe(LIMITED)
  await chat.pass(20_000, reading(0, NOW + 20_000))
  await eventually(async () => expect(await actions.send(card)).toBe('done'))
})

it('refuses queued sends with no reset of their own until the published continue time', async () => {
  const { current, fence, journal } = await relaunchedChat(null)
  const record = current.store.getRecord(SESSION)!
  const { turnItemId } = (await journal.reads.usageLimitCut())!
  const refusedAt = (now: number, limitedAccount?: string, chat = record) =>
    usageLimitRefusal(
      {
        now: () => now,
        readStatusSummary: () => ({
          usageLimitContinue: {
            turnItemId,
            resetsAt: NOW,
            continueAt: RESET,
            limitedAccount,
            state: 'off'
          }
        })
      },
      { sessionId: SESSION, journal },
      chat
    )
  expect(await refusedAt(RESET - 1, 'other')).toMatchObject({ refusal: { message: LIMITED } })
  expect(await refusedAt(RESET, 'other')).toBeNull()
  // The same account can still be out of quota past the reset.
  expect(await refusedAt(RESET - 1)).toMatchObject({ refusal: { message: LIMITED } })
  expect(await refusedAt(RESET)).toBeNull()
  // The chat has since moved to another provider, which that limit says nothing about.
  const switched = { ...record, providerSwitchedAtFence: fence() + 1 }
  expect(await refusedAt(RESET - 1, 'other', switched)).toBeNull()
})

it.each(['send', 'sendAll'] as const)(
  'refuses %s for the limited provider and lets a card for another provider go',
  async (action) => {
    const chat = await relaunchedChat()
    const { current, journal } = chat
    const actions = queueActions(chat)
    chat.setEnabled(false)
    const mine = await actions.queue('for the limited provider')
    const pick = await actions.queue('for another provider', { agent: 'claude' })
    await actions.queue('for another provider too', { agent: 'claude' })
    expect(await actions.stop()).toMatchObject({ ok: true })
    expect(await actions[action](mine)).toBe(LIMITED)

    await journal.queuedMessages.withdraw([mine])
    expect(await actions[action](pick)).toBe('done')
    await eventually(() => expect(current.store.getRecord(SESSION)?.provider).toBe('claude'))
  }
)

it('refuses Resume until the reset, even with only a card for another provider waiting', async () => {
  const chat = await relaunchedChat()
  const actions = queueActions(chat)
  chat.setEnabled(false)
  await actions.queue('for another provider', { agent: 'claude' })
  expect(await actions.stop()).toMatchObject({ ok: true })
  expect(await actions.resume()).toBe(LIMITED)

  await chat.pass(60_000, null)
  expect(await actions.resume()).toBe('done')
  await eventually(() => expect(chat.current.store.getRecord(SESSION)?.provider).toBe('claude'))
})

it('shows an automation run the limit holds alone, through the reset, until its own Send', async () => {
  const chat = await relaunchedChat()
  const { current, host, pass } = chat
  const actions = queueActions(chat)
  chat.setEnabled(false)
  const run = await actions.queue('nightly run', { origin: 'automation-run' })
  await pass(5_000, null)
  expect(await current.queuePause()).toBeNull()
  expect((await publishedQueue(host)).shown).toEqual([run])
  expect(await actions.send(run)).toBe(LIMITED)

  await pass(60_000, null)
  expect((await publishedQueue(host)).shown).toEqual([run])
  expect(await current.handoff(run)).toBeUndefined()
  const before = current.dispatch.mock.calls.length
  expect(await actions.send(run)).toBe('done')
  await eventually(async () => expect((await current.handoff(run))?.handedOverAt).toBeDefined())
  expect((await publishedQueue(host)).shown).toEqual([])
  expect(await actions.send(run)).toBe('done')
  expect(current.dispatch.mock.calls).toHaveLength(before + 1)
})

it('shows every Orca message the limit holds and never offers a Send all that is refused', async () => {
  const chat = await relaunchedChat()
  const { current, host, pass } = chat
  const actions = queueActions(chat)
  chat.setEnabled(false)
  const first = await actions.queue('first')
  const run = await actions.queue('nightly run', { origin: 'automation-run' })
  const answer = await actions.queue('card answer', { origin: 'card-answer' })
  const second = await actions.queue('second')
  await pass(60_000, null)
  expect(await current.queuePause()).toBeNull()
  const { cards, messages, older, olderCards, shown } = await publishedQueue(host)
  expect(shown).toEqual([first, run, answer, second])
  expect(queueBatchOffer(messages, cards, undefined).block).toBe('separate')
  expect(olderCards.map(({ messageId }) => messageId)).toEqual([first, second])
  expect(queueBatchOffer(older, olderCards, undefined).block).toBeUndefined()
})

it('sends every shown card after the reset from an app that cannot see the automation run', async () => {
  const chat = await relaunchedChat()
  const { dispatch } = chat.current
  const actions = queueActions(chat)
  chat.setEnabled(false)
  await actions.queue('first')
  const run = await actions.queue('nightly run', { origin: 'automation-run' })
  await actions.queue('second')
  await chat.pass(60_000, null)
  expect(await chat.current.queuePause()).toBeNull()
  const before = dispatch.mock.calls.length
  expect(await actions.sendAll()).toBe('done')
  await eventually(() => expect(dispatch.mock.calls).toHaveLength(before + 1))
  const sent = JSON.stringify(dispatch.mock.calls[before]![0].body.blocks)
  expect(sent).toContain('first')
  expect(sent).toContain('second')
  expect(sent).not.toContain('nightly run')
  expect(await chat.journal.queuedMessages.get(run)).toMatchObject({ state: 'waiting' })
})

it.each(['bot-created', 'card-answer', 'took-over'] as const)(
  'never shows, edits or clears the text of a held %s message, and still sends it whole',
  async (origin) => {
    const chat = await relaunchedChat()
    const { current, host, pass } = chat
    const actions = queueActions(chat)
    chat.setEnabled(false)
    const mine = await actions.queue('mine')
    const mail = await actions.queue('agent mail', { mail: true })
    const orcas = await actions.queue('INTERNAL', { origin })
    const run = await actions.queue('INTERNAL', { origin: 'automation-run' })
    await pass(60_000, null)
    const { cards, messages, shown } = await publishedQueue(host)
    expect(shown).toEqual([mine, mail, orcas, run])
    // A Stop shows them without the limit's mark.
    const stopped = messages.map((message) => ({ ...message, limitHeld: undefined }))
    for (const drawn of [cards, projectQueuedMessageCards(stopped, [], { queuePaused: true })]) {
      expect(JSON.stringify(drawn)).not.toContain('INTERNAL')
      expect(drawn.map(({ orca }) => orca)).toEqual([
        undefined,
        undefined,
        origin,
        'automation-run'
      ])
      expect(drawn.map(({ notEditable }) => notEditable === true)).toEqual([
        false,
        false,
        true,
        true
      ])
      expect(drawn.filter(clearAllTakes).map(({ messageId }) => messageId)).toEqual([mine, run])
      const hold = drawn === cards ? 'turn' : 'queue-paused'
      expect(drawn.map((card) => card.hold)).toEqual([hold, hold, hold, hold])
    }
    const { body } = messages.find(({ messageId }) => messageId === orcas)!
    expect(queuedMessageWithEdit(body, { text: 'edited' })).toEqual({
      ok: false,
      reason: 'not-editable'
    })

    const before = current.dispatch.mock.calls.length
    expect(await actions.send(orcas)).toBe('done')
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(current.dispatch.mock.calls[before]![0].body).toMatchObject({
      origin,
      blocks: hostTestMessage('INTERNAL').blocks
    })
  }
)

it('redraws a held run when the limit’s mark comes or goes under an unchanged queue', () => {
  const queue = (limit: { limitHeld?: true }): AgentSessionQueuedMessage[] =>
    ['mine', 'run', 'too'].map((messageId, position) => ({
      messageId,
      position,
      state: 'waiting',
      queuePaused: true,
      ...limit,
      ...(position === 0 ? { batchRevision: 'same' } : {}),
      body: {
        ...hostTestMessage(messageId),
        ...(position === 1 ? { origin: 'automation-run' as const } : {})
      }
    }))
  const source = createQueueBatchCardSource()
  const shown = (messages: AgentSessionQueuedMessage[]) =>
    projectQueuedMessageCards(source(messages), [], {}).map(({ messageId }) => messageId)
  expect(shown(queue({}))).toEqual(['mine', 'too'])
  expect(shown(queue({ limitHeld: true }))).toEqual(['mine', 'run', 'too'])
  expect(shown(queue({}))).toEqual(['mine', 'too'])
})

it('keeps Orca messages a Clear holds out of the cards, also at a limit', async () => {
  const chat = await relaunchedChat()
  const { current, fence, host, journal } = chat
  const actions = queueActions(chat)
  chat.setEnabled(false)
  const run = await actions.queue('nightly run', { origin: 'automation-run' })
  const answer = await actions.queue('card answer', { origin: 'card-answer' })
  const mine = await actions.queue('mine')
  expect((await publishedQueue(host)).shown).toEqual([run, answer, mine])
  await journal.write({
    kind: 'context-clear',
    boundary: { operationId: 'clear-1', afterFence: fence(), clearedAt: NOW }
  })
  const { messages, shown } = await publishedQueue(host)
  expect(messages.map(({ queuePaused }) => queuePaused)).toEqual([true, true, true])
  expect(await current.queuePause()).toBeNull()
  expect(shown).toEqual([mine])
  for (const id of [run, answer]) {
    expect(await journal.queuedMessages.get(id)).toMatchObject({ state: 'waiting' })
  }
})

it('keeps the other cards of a limited queue as they are when Edit opens and closes', async () => {
  const chat = await relaunchedChat()
  const { host, journal } = chat
  const actions = queueActions(chat)
  chat.setEnabled(false)
  const first = await actions.queue('first')
  await actions.queue('nightly run', { origin: 'automation-run' })
  await actions.queue('second')
  const { sessions } = host.collaboratorsForTests()
  const gate = structuredQueueSendGate({ store: chat.current.store, sessions }, SESSION, () => NOW)
  const published = async () => (await readQueuePublication(journal, gate))!.queuedMessages
  const closed = await published()
  expect(closed.map(({ limitHeld }) => limitHeld)).toEqual([true, true, true])
  const { fingerprint } = (await journal.queuedMessages.get(first))!
  const owner = { callerKey: 'device', editId: 'edit-1' }
  await journal.queuedMessages.editLeases.acquire(owner, { messageId: first, fingerprint })
  const editing = await published()
  expect(editing[0]).toMatchObject({ limitHeld: true, batchBlock: 'editing' })
  expect(editing[1]).toBe(closed[1])
  expect(editing[2]).toBe(closed[2])
  expect(queueBatchSourceList(editing)).toBe(queueBatchSourceList(closed))
  await journal.queuedMessages.editLeases.release(owner, first)
  const reopened = await published()
  expect(reopened[1]).toBe(closed[1])
  expect(queueBatchSourceList(reopened)).toBe(queueBatchSourceList(closed))
})

it.each([
  ['a one-person chat', SESSION],
  ['a group seat', 'bot-group-member-scout']
])('keeps an Orca message a restart holds out of the cards in %s', async (_name, sessionId) => {
  const current = await createQueuedMessageTestRig({ restartable: true, sessionId })
  onTestFinished(() => current.dispose())
  await current.workingSend()
  await current.journal().queuedMessages.insert({
    messageId: hostTestOperationId(),
    body: { ...hostTestMessage('card answer'), origin: 'card-answer' },
    unattended: true,
    deliveryMode: 'queue'
  })
  await current.restartHostProcess()
  const { messages, shown } = await publishedQueue(current.host, sessionId)
  expect(messages).toHaveLength(1)
  expect(messages[0]).toMatchObject({ queuePaused: true })
  expect(shown).toEqual([])
})

it('still shows a Stop pressed after the limit, behind mail the limit alone holds', async () => {
  const chat = await relaunchedChat()
  const actions = queueActions(chat)
  chat.setEnabled(false)
  await actions.queue('agent mail', { mail: true })
  await actions.queue('mine')
  expect(await chat.current.queuePause()).toBeNull()
  expect(await actions.stop()).toMatchObject({ ok: true })
  expect(await chat.current.queuePause()).toEqual({ reason: 'stopped' })
})

it('hides a released limit from the pause bar, then shows a later limited /compact as failed', async () => {
  const chat = await relaunchedChat()
  const { current, fence, journal, pass } = chat
  const actions = queueActions(chat)
  chat.setEnabled(false)
  const first = await actions.queue('first')
  await pass(65_000, reading(0, NOW + 65_000))
  await pass(80_000, reading(0, NOW + 80_000))
  await eventually(async () => expect(await journal.queuedMessages.failureHolds()).toBe(false))
  expect(await journal.reads.usageLimitCut()).toMatchObject({ resetsAt: RESET })
  expect(await current.queuePause()).toBeNull()

  expect(await actions.send(first)).toBe('done')
  await eventually(async () => expect((await current.handoff(first))?.handedOverAt).toBeDefined())
  await completeContinue(chat, await current.handoffId(first), NOW + 80_000)
  await journal.appendItem(
    { provider: 'orca', clientMessageId: 'compact-entry' },
    { ...hostTestMessage('/compact'), command: { name: 'compact' } },
    { fence: fence(), turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await appendUsageLimitedTurn(journal, {
    fence: fence(),
    name: 'compact:limited',
    at: NOW + 80_000,
    userItemId: agentJournalSubmissionKey('compact-entry'),
    resetsAt: NOW + 200_000
  })
  await actions.queue('second')
  expect(await journal.reads.usageLimitCut()).toBeNull()
  // The earlier release still stands, yet the bar must not need the cut read for this turn.
  expect(journal.queuedMessages.releasedMailTurn).toBeDefined()
  vi.spyOn(journal.reads, 'usageLimitCut').mockRejectedValue(new Error('unneeded cut read'))
  expect(await current.queuePause()).toEqual({ reason: 'failed' })
})

function taskBrief(dispatchId = 'dispatch'): RigSendOptions {
  return {
    internal: true,
    from: {
      kind: 'agent',
      senders: [],
      orchestration: { message: 'task', runId: 'run', taskId: 'task', dispatchId }
    }
  }
}

/** Queues a brief behind the usage-limited turn and returns its card. */
async function queuedBrief(current: QueuedMessageTestRig, dispatchId?: string): Promise<string> {
  const sent = await current.send('follow up', 'queue-if-active', taskBrief(dispatchId)).result
  if (!sent.ok || !('queued' in sent.value)) {
    throw new Error('Expected the brief to queue behind the limited request')
  }
  return sent.value.queued.messageId
}

it('hands over a task brief sent after a limit nobody continues resets', async () => {
  const { current, journal, pass, setEnabled } = await relaunchedChat()
  setEnabled(false)
  await pass(65_000, reading(0, NOW + 65_000))
  await pass(80_000, reading(0, NOW + 80_000))
  expect(await journal.queuedMessages.failureHolds()).toBe(false)
  const brief = current.send('follow up', 'queue-if-active', taskBrief())
  expect(await brief.result).toMatchObject({ ok: true, value: { submission: expect.anything() } })
  await eventually(async () =>
    expect((await current.submission(brief.id))?.handedOverAt).toBeDefined()
  )
})

it('releases a waiting task brief but not a queued draft once the limit resets', async () => {
  const { current, fence, journal, pass, setEnabled } = await relaunchedChat()
  setEnabled(false)
  await journal.queuedMessages.insert({ messageId: 'draft', body: hostTestMessage('my draft') })
  const card = await queuedBrief(current)
  await pass(5_000, reading(100, NOW + 5_000))
  expect(await journal.queuedMessages.get(card)).toMatchObject({ state: 'waiting' })
  await pass(65_000, reading(0, NOW + 65_000))
  await pass(80_000, reading(0, NOW + 80_000))
  await eventually(async () => expect((await current.handoff(card))?.handedOverAt).toBeDefined())
  await completeContinue({ current, journal, fence }, await current.handoffId(card), NOW + 80_001)
  expect(await journal.queuedMessages.pauses()).toMatchObject([{ messageIds: ['draft'] }])
  expect(await journal.queuedMessages.get('draft')).toMatchObject({ state: 'waiting' })
})

it('never hands over a held brief whose Dispatch was stopped or abandoned', async () => {
  const { current, journal, pass, setEnabled } = await relaunchedChat()
  setEnabled(false)
  const db = new OrchestrationDb(':memory:')
  const runtime = new OrcaRuntimeService()
  runtime.parts.crew.setOrchestrationDb(db)
  current.host.deps.queuedAgentMessageOwed = (id, from) =>
    runtime.parts.mail.structuredSessionMail.owed(id, from)
  const run = db.runs.createRun({
    objective: 'x',
    coordinatorHandle: null,
    coordinatorPaneKey: null
  })
  const heldBrief = async () => {
    const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
      taskSpec: 'follow up',
      taskRunId: run.id,
      creator: { kind: 'terminal', handle: 'term_coordinator' },
      maxDepth: 3,
      startOptions: {},
      runtimeEpoch: 'epoch'
    })
    db.workerDispatches.markWorkerStartUnknown(dispatch.id, 'turn_start_unobserved', 'queued')
    return { dispatchId: dispatch.id, card: await queuedBrief(current, dispatch.id) }
  }
  try {
    const abandoned = await heldBrief()
    const stopped = await heldBrief()
    const live = await heldBrief()
    db.workerAbandonment.abandonWorkerDispatch(abandoned.dispatchId, 'epoch')
    db.workerStops.beginWorkerStop(stopped.dispatchId, 'epoch')
    await pass(65_000, reading(0, NOW + 65_000))
    await pass(80_000, reading(0, NOW + 80_000))
    await eventually(async () =>
      expect((await current.handoff(live.card))?.handedOverAt).toBeDefined()
    )
    for (const { card } of [abandoned, stopped]) {
      expect(await journal.queuedMessages.get(card)).toMatchObject({ state: 'withdrawn' })
      expect(await current.handoff(card)).toBeUndefined()
    }
  } finally {
    db.close()
  }
})

it('discards stale quota when the chat relaunches while its account is being resolved', async () => {
  const { host, pass, relaunch } = await relaunchedChat()
  const stale = reading(0, NOW - 1)
  expect(await pass(5_000, stale)).toEqual([])
  const resolve = host.deps.launchAccountHome!
  host.deps.launchAccountHome = async (...args) => {
    host.deps.launchAccountHome = resolve
    await relaunch()
    return resolve(...args)
  }
  expect(await pass(20_000, stale)).toEqual([])
  expect(await pass(25_000, stale)).toEqual([])
  expect(await pass(30_000, reading(0, NOW + 30_000))).toEqual([])
  expect(await pass(45_000, reading(0, NOW + 45_000))).toHaveLength(1)
})

// Startup must commit ownership before this recovery race can reach journal admission.
it('refuses a continue when startup proves a new launch before the journal accepts it', async () => {
  const { current, journal, pass, rest } = await relaunchedChat()
  const { store } = current
  await rest()
  const previous = store.getRecord(SESSION)!
  const { record } = await store.reserveOwner({
    sessionId: SESSION,
    location: previous.location,
    provider: previous.provider,
    accountHome: previous.accountHome,
    expectedFence: previous.lease.runtimeFence,
    claimKeyId: 'key-1',
    handoffOperationId: null,
    probe: { outcome: 'indeterminate', reason: 'fixture' },
    spawnToken: 'next-start',
    operation: {
      callerKey: QUEUED_RIG_CALLER.callerKey,
      operationId: hostTestOperationId(),
      fingerprint: 'reserve-next-start'
    },
    now: NOW
  })
  const fence = record.lease.runtimeFence
  await store.commitProcessIdentity({
    sessionId: SESSION,
    fence,
    process: { hostId: 'local', pid: 4242, processStartTimeMs: NOW, spawnToken: 'next-start' },
    now: NOW
  })
  expect(record.launchedAccount!.fence).toBeLessThan(fence)
  expect(await pass(5_000, reading(0, NOW + 5_000))).toEqual([])

  const write = journal.write.bind(journal)
  let attempted: string | undefined
  journal.write = async (operation, prepare) => {
    if (operation.kind === 'send-admission' && operation.continuationOfTurnItemId) {
      attempted = operation.input.clientMessageId
      await store.proveOwner({
        sessionId: SESSION,
        fence,
        launchAccount: { kind: 'fresh', route: 'unknown', accountHome: previous.accountHome },
        now: NOW + 20_000
      })
    }
    return write(operation, prepare)
  }
  expect(await pass(20_000, reading(0, NOW + 20_000))).toEqual([])
  expect(attempted).toBeDefined()
  expect(store.getRecord(SESSION)?.launchedAccount?.fence).toBe(fence)
  expect(await journal.reads.submission(attempted!)).toBeUndefined()
}, 90_000)

it.each(['off', 'cancelled', 'enabled'])(
  'holds Antigravity mail while Continue is on, and releases it on clear room when %s',
  async (mode) => {
    let clock = NOW
    const resetsAt = NOW + 4 * 86_400_000
    const home = { variable: 'GEMINI_HOME', path: '/homes/a' }
    const current = await createQueuedMessageTestRig({
      now: () => clock,
      restartable: true,
      accountKey: () => 'a',
      acquiredAccountHome: () => home,
      attach: {
        provider: 'antigravity',
        agent: 'antigravity',
        accountHome: home,
        providerHandle: undefined
      },
      hostDeps: {
        agents: structuredAgentsDeclaringNothing([
          acpStructuredAgentDefinition(acpLaunchSpecFor('antigravity')!)
        ]),
        launchAccountHome: async () => home
      },
      usageLimitAutoContinue: {
        isEnabled: () => mode !== 'off',
        isWorkspaceAsleep: () => false,
        subscribe: () => () => {},
        launchAccountId: () => 'a',
        savedAntigravityUsage: () => ({
          provider: 'antigravity',
          status: 'ok',
          error: null,
          updatedAt: NOW + 60_000,
          session: null,
          weekly: null,
          buckets: ['gemini', '3p'].map((group) => ({
            id: `${group}-weekly`,
            name: group,
            usedPercent: 60,
            resetsAt,
            windowMinutes: 10080,
            resetDescription: null
          }))
        })
      }
    })
    onTestFinished(() => current.dispose())
    const { host, store } = current
    await eventually(() =>
      expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
    )
    await store.setSessionTabVisibility(SESSION, true)
    const { journal } = await host.conversation(SESSION)
    const fence = () => store.getRecord(SESSION)!.lease.runtimeFence
    await appendUsageLimitedTurn(journal, { fence: fence(), resetsAt })
    const cut = (await journal.reads.usageLimitCut())!
    const controller = host.usageLimitContinue
    if (mode === 'cancelled') {
      await controller.cancel({ sessionId: SESSION, turnItemId: cut.turnItemId, resetsAt })
    }
    const mail = await current.send('waiting mail', 'queue-if-active', {
      internal: true,
      from: {
        kind: 'agent',
        senders: [],
        orchestration: {
          message: 'mail-notice',
          mailbox: 'fixture',
          dispatchId: null,
          messages: []
        }
      }
    }).result
    if (!mail.ok || !('queued' in mail.value)) {
      throw new Error('Expected waiting mail')
    }
    const card = mail.value.queued.messageId
    clock += 120_000
    await controller.tick()
    const state = controller.readState(SESSION, cut)
    expect
      .soft(state?.continueAt ?? state?.resetsAt)
      .toBe(mode === 'enabled' ? resetsAt : NOW + 60_000)
    if (mode !== 'enabled') {
      expect(journal.queuedMessages.releasedMailTurn).toBe(cut.turnItemId)
      await eventually(async () =>
        expect((await current.handoff(card))?.handedOverAt).toBeDefined()
      )
      expect(
        (await journal.reads.pendingSubmissions()).filter(
          ({ origin, queuedMessageId }) => origin === 'host' && !queuedMessageId
        )
      ).toEqual([])
      return
    }
    clock += 30_000
    await controller.tick()
    expect(journal.queuedMessages.releasedMailTurn).toBeUndefined()
    expect(await current.handoff(card)).toBeUndefined()
    const pending = await journal.reads.pendingSubmissions()
    expect(pending).toHaveLength(1)
    const id = pending[0]!.clientMessageId
    await eventually(async () => expect((await current.submission(id))?.handedOverAt).toBeDefined())
    await completeContinue({ current, journal, fence }, id, clock)
    await eventually(async () => expect((await current.handoff(card))?.handedOverAt).toBeDefined())
  }
)
