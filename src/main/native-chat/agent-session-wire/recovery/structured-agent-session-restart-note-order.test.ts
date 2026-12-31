import { afterEach, expect, it, vi } from 'vitest'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import {
  AGENT_SESSION_START_NOTICE_COPY,
  agentSessionRestartFailureDetails
} from '#shared/agent-session/failures/agent-session-start-notice-words'
import { sayAgentSessionFailureEnglish } from '#shared/agent-session/failures/agent-session-failure-copy'
import {
  isStructuredAgentSessionStartFailureRow,
  structuredAgentSessionStartFailureRowIdentity
} from '#shared/agent-session/failures/structured-agent-session-start-failure-row-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalRenderItem,
  type AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import {
  AGENT_SESSION_RESTART_CONTINUATION_NOTE,
  AGENT_SESSION_RESTART_CONTINUATION_REFUSED_NOTE,
  AGENT_SESSION_RESTART_NOT_CONNECTED_NOTE
} from '#shared/agent-session/lifecycle/stopping/agent-session-restart-continuation'
import { projectStructuredAgentSessionMessages } from '#shared/agent-session/view/structured-agent-session-message-projection'
import { createStructuredAgentSessionMessageProjection } from '#shared/agent-session/view/structured-agent-session-message-stream'
import { stripNoiseMessages } from '#shared/native-chat/transcript/messages/native-chat-noise'
import { nativeChatTurnMembership } from '#shared/native-chat/transcript/turns/native-chat-turn-membership'
import { nativeChatRowsInDrawOrder } from '#shared/native-chat/transcript/turns/native-chat-turn-grouping'
import {
  isContinuedStop,
  joinedRestartFailure,
  withJoinedRestartRows
} from '#shared/native-chat/transcript/continuation/native-chat-joined-restart-rows'
import { latestNativeChatOrcaStopCut } from '#shared/native-chat/transcript/continuation/native-chat-orca-stop-cut'
import { latestNativeChatUsageLimitCut } from '#shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import {
  nativeChatInterruptedContinueState,
  NO_NATIVE_CHAT_INTERRUPTED_CONTINUE_ATTEMPT
} from '#shared/native-chat/transcript/continuation/native-chat-interrupted-continue'
import { isTextBlock } from '#shared/native-chat/native-chat-types'
import { readTestJournalSnapshot } from '../../agent-session-journal/chat-reads/journal-observation.test-support'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as threadId
} from '../host/testing/structured-agent-session-host-test-data.test-fixture'
import { createStructuredAgentSessionLogger } from '../host/structured-agent-session-logger'
import { recordStructuredAgentSessionShutdownCut } from '../termination/structured-agent-session-orca-stop-row'
import { eventually } from '../host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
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

async function interruptedChat() {
  rig = await createQueuedMessageTestRig({ restartable: true })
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

async function failedContinueChat() {
  const { current, cut } = await interruptedChat()
  current.failNextStart(new Error('the agent could not start'))
  expect(
    (await current.host.restartResume.continueInterrupted(SESSION, cut.turnItemId)).outcome
  ).toBe('pending')
  let snap = await readTestJournalSnapshot(current.journal())
  await eventually(async () => {
    snap = await readTestJournalSnapshot(current.journal())
    expect(
      snap.items.some(({ itemId }) => isStructuredAgentSessionStartFailureRow(itemId)) &&
        snap.submissions.some((s) => s.origin === 'host' && s.dispatchState === 'rejected')
    ).toBe(true)
  })
  return { current, cut, snap }
}

it('keeps the SQL Orca-stop cut open after a failed Continue start, closes on retry/send/unknown, and drives shared projection/join guards', async () => {
  const { current, cut, snap } = await failedContinueChat()
  expect(await current.journal().reads.orcaStopCut()).toEqual(cut)
  current.dispatch.mockResolvedValueOnce({
    state: 'accepted',
    providerIdentity: { provider: 'codex', threadId, turnId: 'next', ordinal: 0 }
  })
  expect(
    (await current.host.restartResume.continueInterrupted(SESSION, cut.turnItemId)).outcome
  ).toBe('pending')
  await eventually(async () => {
    expect(await rowTexts(current)).toContain(AGENT_SESSION_RESTART_CONTINUATION_NOTE)
  })
  expect(await current.journal().reads.orcaStopCut()).toBeNull()
  rig?.dispose()

  const s = await failedContinueChat()
  expect(await s.current.journal().reads.orcaStopCut()).toEqual(s.cut)
  await s.current.workingSend()
  expect(await s.current.journal().reads.orcaStopCut()).toBeNull()
  rig?.dispose()

  const u = await interruptedChat()
  u.current.dispatch.mockResolvedValueOnce({ state: 'unknown', reason: 'the reply was lost' })
  await u.current.host.restartResume.continueInterrupted(SESSION, u.cut.turnItemId)
  await eventually(async () => {
    const { submissions } = await readTestJournalSnapshot(u.current.journal())
    expect(submissions.some((x) => x.origin === 'host' && x.dispatchState === 'unknown')).toBe(true)
  })
  expect(await u.current.journal().reads.orcaStopCut()).toBeNull()

  const join = (
    items: readonly AgentJournalRenderItem[],
    subs: readonly AgentJournalSubmission[]
  ) => {
    const msgs = stripNoiseMessages(projectStructuredAgentSessionMessages(items, [], subs))
    const m = nativeChatTurnMembership(msgs, { items, submissions: subs })
    return withJoinedRestartRows({
      messages: nativeChatRowsInDrawOrder(msgs, m.drawOrder),
      turnKeys: nativeChatRowsInDrawOrder(m.turnKeys, m.drawOrder)
    }).messages
  }
  const errCount = (msgs: readonly { id: string }[]) =>
    msgs.filter((m) => isStructuredAgentSessionStartFailureRow(m.id)).length
  const hasNote = (msgs: ReturnType<typeof join>, text: string) =>
    msgs.some((m) => m.blocks.some((b) => isTextBlock(b) && b.text === text))

  // 1) Real post-#95610 pair folds into one stop card with fact-only Details and re-enabled Continue.
  const msgs1 = join(snap.items, snap.submissions)
  const stopBlock = msgs1
    .find((m) => m.blocks.some((b) => isTextBlock(b) && b.orcaStop))
    ?.blocks.find(isTextBlock)
  const restartFail = stopBlock ? joinedRestartFailure(stopBlock) : undefined
  expect(restartFail).toBeDefined()
  expect(errCount(msgs1)).toBe(0)
  const details = agentSessionRestartFailureDetails(
    restartFail,
    { agentName: 'Claude', hostName: 'MacBook Pro' },
    sayAgentSessionFailureEnglish,
    (id, v) =>
      AGENT_SESSION_START_NOTICE_COPY[id].replace(/\{\{(\w+)\}\}/g, (_, k: string) =>
        v && k in v ? String(Reflect.get(v, k)) : ''
      )
  )
  expect(details).toContain("Claude couldn't continue after the restart.")
  expect(details).not.toContain('Send your message')
  const cut1 = latestNativeChatOrcaStopCut(snap.items, snap.submissions)
  expect(cut1).toMatchObject({ turnItemId: cut.turnItemId })
  expect(cut1?.refusedContinuationId).toBeDefined()
  const base = { capability: 'supported' as const, isWorking: false, resuming: false }
  const s0 = nativeChatInterruptedContinueState({
    ...base,
    cut,
    attempt: NO_NATIVE_CHAT_INTERRUPTED_CONTINUE_ATTEMPT
  })
  const s1 = nativeChatInterruptedContinueState({
    ...base,
    cut: cut1,
    attempt: { asked: s0.offeredKey, failedOn: null }
  })
  expect(s1.offeredTurnItemId).toBe(cut.turnItemId)
  expect(s1.offeredKey).not.toBe(s0.offeredKey)

  // 2) Split publication regression (fails on 12db82ba): appending start row with stable submissions matches reload.
  const startIdx = snap.items.findIndex(({ itemId }) =>
    isStructuredAgentSessionStartFailureRow(itemId)
  )
  const emptyOptimistic: never[] = []
  const stream = createStructuredAgentSessionMessageProjection()
  stream(snap.items.slice(0, startIdx), emptyOptimistic, snap.submissions)
  const byStart = (ms: readonly { id: string; answersRestartContinuation?: string }[]) =>
    ms.find((m) => isStructuredAgentSessionStartFailureRow(m.id))?.answersRestartContinuation
  expect(byStart(stream(snap.items, emptyOptimistic, snap.submissions))).toBe(
    byStart(projectStructuredAgentSessionMessages(snap.items, emptyOptimistic, snap.submissions))
  )

  const stopIdx = snap.items.findIndex((i) => i.body.kind === 'status' && i.body.orcaStop)
  const baseItems = snap.items.slice(0, stopIdx + 1)
  const baseSubs = snap.submissions.filter((s) => s.origin !== 'host')
  const hostSub = snap.submissions.find((s) => s.origin === 'host')!
  const hostItem = snap.items.find(
    (i) => i.itemId === agentJournalSubmissionKey(hostSub.clientMessageId)
  )!
  const realErr = snap.items[startIdx]!
  const s0Seq = baseItems.at(-1)!.sequence
  const at = (i: AgentJournalRenderItem, itemId: string, d: number, body = i.body) => ({
    ...i,
    itemId,
    sequence: s0Seq + d,
    observedAt: s0Seq + d,
    body
  })
  const ci = (id: string, d: number) => at(hostItem, agentJournalSubmissionKey(id), d)
  const cs = (id: string, over?: Partial<AgentJournalSubmission>) => ({
    ...hostSub,
    clientMessageId: id,
    payloadFingerprint: `fp-${id}`,
    ...over
  })
  const er = (key: string, d: number, fact?: Parameters<typeof agentSessionFailureWords>[0]) => {
    const body: AgentJournalRenderItem['body'] = fact
      ? {
          kind: 'status',
          tone: 'error',
          ...agentSessionFailureWords(fact, { agentName: 'Claude', surface: 'row' })
        }
      : realErr.body
    return at(
      realErr,
      agentJournalItemKey(structuredAgentSessionStartFailureRowIdentity(key)),
      d,
      body
    )
  }
  const nr = (id: string, text: string, d: number, tone?: 'error') =>
    at(realErr, `orca:restart-continuation:s:${id}`, d, {
      kind: 'status',
      text,
      ...(tone && { tone })
    })
  const run = (xs: AgentJournalRenderItem[], ss: AgentJournalSubmission[], prefix = baseItems) =>
    join([...prefix, ...xs], [...baseSubs, ...ss])

  // 3) Attribution regressions (fail on 12db82ba): mismatched rejection, absent origin, unknown stop scope, setup failure.
  const unknownStop = baseItems.map((it, i) =>
    i === stopIdx ? { ...it, turnScope: { kind: 'unknown' as const } } : it
  )
  const ns = { kind: 'notSignedIn' as const }
  expect(
    errCount(run([ci('c1', 1), er('g2', 2)], [cs('c1', { rejection: refusal.rejection })]))
  ).toBe(1)
  expect(errCount(run([ci('c2', 1), er('g3', 2)], [cs('c2', { origin: undefined })]))).toBe(1)
  expect(errCount(run([ci('c3', 1), er('c3', 2)], [cs('c3')], unknownStop))).toBe(1)
  expect(errCount(run([ci('s', 1), er('g-s', 2, ns)], [cs('s', { rejection: ns })]))).toBe(1)

  // 4) Separate refusal regressions (fail on 12db82ba) & legitimate same-window triples (both orders).
  const ref = AGENT_SESSION_RESTART_CONTINUATION_REFUSED_NOTE
  expect(hasNote(run([nr('a', ref, 1, 'error'), ci('b', 2), er('g-b', 3)], [cs('b')]), ref)).toBe(
    true
  )
  expect(
    hasNote(
      run([ci('b', 1), er('g-b', 2), ci('c', 3), nr('c', ref, 4, 'error')], [cs('b'), cs('c')]),
      ref
    )
  ).toBe(true)
  for (const [noteText, noteFirst] of [
    [ref, false],
    [AGENT_SESSION_RESTART_NOT_CONNECTED_NOTE, false],
    [ref, true]
  ] as const) {
    const seq = noteFirst
      ? [nr('n', noteText, 2, 'error'), er('g-t', 3)]
      : [er('g-t', 2), nr('n', noteText, 3, 'error')]
    const m = run([ci('t', 1), ...seq], [cs('t')])
    expect(errCount(m)).toBe(0)
    expect(hasNote(m, noteText)).toBe(false)
  }

  // 5) Successful note joins; usage-limit cut never skips refused restart continuations.
  const okStop = run([nr('ok', AGENT_SESSION_RESTART_CONTINUATION_NOTE, 1)], [])
    .find((m) => m.blocks.some((b) => isTextBlock(b) && b.orcaStop))!
    .blocks.find(isTextBlock)!
  expect(isContinuedStop(okStop)).toBe(true)
  expect(
    latestNativeChatUsageLimitCut([...baseItems, ci('u', 1)], [...baseSubs, cs('u')])
  ).toBeNull()
})
