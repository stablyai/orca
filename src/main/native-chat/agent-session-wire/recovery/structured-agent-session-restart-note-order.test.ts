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
import {
  projectStructuredAgentSessionMessages,
  structuredAgentSessionReplacedStartFailureRowIds
} from '#shared/agent-session/view/structured-agent-session-message-projection'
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
import { nativeChatInterruptedContinueState } from '#shared/native-chat/transcript/continuation/native-chat-interrupted-continue'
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

const cutOf = (r: QueuedMessageTestRig) => r.journal().reads.orcaStopCut()
const go = (r: QueuedMessageTestRig, id: string) =>
  r.host.restartResume.continueInterrupted(SESSION, id)
const [isErr, subKey] = [isStructuredAgentSessionStartFailureRow, agentJournalSubmissionKey]

async function failedContinueChat() {
  const { current, cut } = await interruptedChat()
  current.failNextStart(new Error('the agent could not start'))
  expect((await go(current, cut.turnItemId)).outcome).toBe('pending')
  let snap = await readTestJournalSnapshot(current.journal())
  await eventually(async () => {
    snap = await readTestJournalSnapshot(current.journal())
    expect(
      snap.items.some((i) => isErr(i.itemId)) &&
        snap.submissions.some((x) => x.origin === 'host' && x.dispatchState === 'rejected')
    ).toBe(true)
  })
  return { current, cut, snap }
}

it('keeps the SQL Orca-stop cut open after a failed Continue start, closes on retry/send/unknown, and drives shared projection/join guards', async () => {
  const okText = AGENT_SESSION_RESTART_CONTINUATION_NOTE
  const { current, cut, snap } = await failedContinueChat()
  expect(await cutOf(current)).toEqual(cut)
  const pid = { provider: 'codex' as const, threadId, turnId: 'next', ordinal: 0 }
  current.dispatch.mockResolvedValueOnce({ state: 'accepted', providerIdentity: pid })
  expect((await go(current, cut.turnItemId)).outcome).toBe('pending')
  await eventually(async () => expect(await rowTexts(current)).toContain(okText))
  expect(await cutOf(current)).toBeNull()
  rig?.dispose()
  const s = await failedContinueChat()
  expect(await cutOf(s.current)).toEqual(s.cut)
  await s.current.workingSend()
  expect(await cutOf(s.current)).toBeNull()
  rig?.dispose()
  const u = await interruptedChat()
  u.current.dispatch.mockResolvedValueOnce({ state: 'unknown', reason: 'the reply was lost' })
  await go(u.current, u.cut.turnItemId)
  await eventually(async () => {
    const { submissions } = await readTestJournalSnapshot(u.current.journal())
    expect(submissions.some((x) => x.origin === 'host' && x.dispatchState === 'unknown')).toBe(true)
  })
  expect(await cutOf(u.current)).toBeNull()

  type JI = AgentJournalRenderItem
  type JS = AgentJournalSubmission
  const draw = nativeChatRowsInDrawOrder
  const empty: never[] = []
  const join = (items: readonly JI[], subs: readonly JS[]) => {
    const ms = stripNoiseMessages(projectStructuredAgentSessionMessages(items, empty, subs))
    const m = nativeChatTurnMembership(ms, { items, submissions: subs })
    const o = { messages: draw(ms, m.drawOrder), turnKeys: draw(m.turnKeys, m.drawOrder) }
    return withJoinedRestartRows(o).messages
  }
  const ec = (ms: readonly { id: string }[]) => ms.filter((m) => isErr(m.id)).length
  const has = (ms: ReturnType<typeof join>, t: string) =>
    ms.some((m) => m.blocks.some((b) => isTextBlock(b) && b.text === t))
  const stopOf = (ms: ReturnType<typeof join>) =>
    ms.find((m) => m.blocks.some((b) => isTextBlock(b) && b.orcaStop))?.blocks.find(isTextBlock)
  const rfOf = (ms: ReturnType<typeof join>) => stopOf(ms) && joinedRestartFailure(stopOf(ms)!)

  // 1) Real post-#95610 pair folds into one stop card with fact-only Details and re-enabled Continue.
  const msgs1 = join(snap.items, snap.submissions)
  const rf = rfOf(msgs1)
  expect([Boolean(rf), ec(msgs1)]).toEqual([true, 0])
  const copy = AGENT_SESSION_START_NOTICE_COPY
  const fmt = (id: keyof typeof copy, v?: Record<string, string | number>) =>
    copy[id].replace(/\{\{(\w+)\}\}/g, (_, k: string) => (v && k in v ? String(v[k]) : ''))
  const who = { agentName: 'Claude', hostName: 'MacBook Pro' }
  const det = agentSessionRestartFailureDetails(rf, who, sayAgentSessionFailureEnglish, fmt)
  expect(det).toContain("Claude couldn't continue after the restart.")
  expect(det).not.toContain('Send your message')
  const cut1 = latestNativeChatOrcaStopCut(snap.items, snap.submissions)
  const baseC = { capability: 'supported' as const, isWorking: false, resuming: false }
  const cState = (c: typeof cut1, asked: string | null) =>
    nativeChatInterruptedContinueState({ ...baseC, cut: c, attempt: { asked, failedOn: null } })
  const s0 = cState(cut, null)
  const s1 = cState(cut1, s0.offeredKey)
  expect([cut1?.turnItemId, Boolean(cut1?.refusedContinuationId)]).toEqual([cut.turnItemId, true])
  expect([s1.offeredTurnItemId, s1.offeredKey !== s0.offeredKey]).toEqual([cut.turnItemId, true])

  // 2) Split publication regression (fails on 12db82ba): appending start row with stable submissions matches reload.
  const startIdx = snap.items.findIndex((i) => isErr(i.itemId))
  const stream = createStructuredAgentSessionMessageProjection()
  stream(snap.items.slice(0, startIdx), empty, snap.submissions)
  const byStart = (ms: readonly { id: string; answersRestartContinuation?: string }[]) =>
    ms.find((m) => isErr(m.id))?.answersRestartContinuation
  const full = projectStructuredAgentSessionMessages(snap.items, empty, snap.submissions)
  expect(byStart(stream(snap.items, empty, snap.submissions))).toBe(byStart(full))

  const stopIdx = snap.items.findIndex((i) => i.body.kind === 'status' && i.body.orcaStop)
  const baseI = snap.items.slice(0, stopIdx + 1)
  const baseS = snap.submissions.filter((x) => x.origin !== 'host')
  const hostSub = snap.submissions.find((x) => x.origin === 'host')!
  const hostItem = snap.items.find((i) => i.itemId === subKey(hostSub.clientMessageId))!
  const realErr = snap.items[startIdx]!
  const s0Seq = baseI.at(-1)!.sequence
  const at = (i: JI, itemId: string, d: number, body = i.body) =>
    Object.assign({}, i, { itemId, sequence: s0Seq + d, observedAt: s0Seq + d, body })
  const ci = (id: string, d: number) => at(hostItem, subKey(id), d)
  const cs = (id: string, o?: Partial<JS>) =>
    Object.assign({}, hostSub, { clientMessageId: id, payloadFingerprint: `fp-${id}` }, o)
  const er = (k: string, d: number, fact?: Parameters<typeof agentSessionFailureWords>[0]) => {
    const id = agentJournalItemKey(structuredAgentSessionStartFailureRowIdentity(k))
    const w = fact && agentSessionFailureWords(fact, { agentName: 'Claude', surface: 'row' })
    return at(realErr, id, d, w ? { kind: 'status', tone: 'error', ...w } : realErr.body)
  }
  const nr = (id: string, text: string, d: number, tone?: 'error') =>
    at(realErr, `orca:restart-continuation:s:${id}`, d, { kind: 'status', text, tone })
  const rn = (id: string, d: number, text = ref) => nr(id, text, d, 'error')
  const run = (xs: JI[], ss: JS[], p = baseI) => join([...p, ...xs], [...baseS, ...ss])

  // 3) Attribution, separate refusal, same-window triple, and same-stop A->B->B regressions.
  const badStop = baseI.with(stopIdx, { ...baseI[stopIdx]!, turnScope: { kind: 'unknown' } })
  const [ns, hs] = [{ kind: 'notSignedIn' as const }, { kind: 'hostStopped' as const }]
  const ref = AGENT_SESSION_RESTART_CONTINUATION_REFUSED_NOTE
  const nc = AGENT_SESSION_RESTART_NOT_CONNECTED_NOTE
  const um = (id: string, d: number) =>
    at(hostItem, subKey(id), d, {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: id }]
    })
  expect(ec(run([ci('c1', 1), er('g2', 2)], [cs('c1', { rejection: refusal.rejection })]))).toBe(1)
  expect(ec(run([ci('c2', 1), er('g3', 2)], [cs('c2', { origin: undefined })]))).toBe(1)
  expect(ec(run([ci('c3', 1), er('c3', 2)], [cs('c3')], badStop))).toBe(1)
  expect(ec(run([ci('s', 1), er('g-s', 2, ns)], [cs('s', { rejection: ns })]))).toBe(1)
  const rA = run([rn('a', 1), ci('b', 2), er('g-b', 3)], [cs('b')])
  const rB = run([ci('b', 1), er('g-b', 2), ci('c', 3), rn('c', 4)], [cs('b'), cs('c')])
  const refSub = cs('r1', { rejection: refusal.rejection })
  const pend = cs('r2', { dispatchState: 'pending', resolvedAt: null, rejection: undefined })
  const rPend = run([ci('r1', 1), rn('r1', 2), ci('r2', 3)], [refSub, pend])
  const rFail = run([ci('r1', 1), rn('r1', 2), ci('r2', 3), er('g-r2', 4)], [refSub, cs('r2')])
  const rC = [has(rA, ref), has(rB, ref), has(rPend, ref), has(rFail, ref), ec(rFail)]
  expect(rC).toEqual([true, true, true, true, 1])
  expect([rfOf(rPend), rfOf(rFail)]).toEqual([undefined, undefined])
  for (const [nt, seq] of [
    [ref, [er('g-t', 2), rn('n', 3)]],
    [nc, [er('g-t', 2), rn('n', 3, nc)]],
    [ref, [rn('n', 2), er('g-t', 3)]]
  ] as const) {
    const m = run([ci('t', 1), ...seq], [cs('t')])
    expect([ec(m), has(m, nt)]).toEqual([0, false])
  }
  // Same-stop A (auto fail) -> B (manual fail) -> B (manual accept) with distinct fingerprints (fails on 6196bfdc).
  const [aErr, bErr] = [er('g-a', 2), er('g-b1', 4, hs)]
  const abI = [ci('a', 1), aErr, ci('b1', 3), bErr]
  const subAt = (id: string, fp: string, t: number, o?: Partial<JS>) =>
    cs(id, { payloadFingerprint: fp, submittedAt: t, resolvedAt: t + 1, ...o })
  const aSub = subAt('a', 'fp-a', 10)
  const b1Sub = subAt('b1', 'fp-b', 20, { rejection: hs })
  const okSub = subAt('b2', 'fp-b', 30, { dispatchState: 'accepted', handedOverAt: 30 })
  const rep = (xs: JI[], ss: JS[]) => {
    const s = structuredAgentSessionReplacedStartFailureRowIds([...baseI, ...xs], [...baseS, ...ss])
    return [s.has(aErr.itemId), s.has(bErr.itemId)]
  }
  const mRetry = run(abI, [aSub, b1Sub])
  const retryRes = [ec(mRetry), rfOf(mRetry)?.kind, ...rep(abI, [aSub, b1Sub])]
  expect(retryRes).toEqual([0, 'hostStopped', true, false])
  const leg = run([ci('a', 1), aErr, rn('a', 2), ci('b1', 3), bErr], [aSub, b1Sub])
  expect([ec(leg), has(leg, ref), rfOf(leg)?.kind]).toEqual([0, false, 'hostStopped'])
  const abbI = [...abI, ci('b2', 5), nr('ok', okText, 6)]
  const abbS = [aSub, b1Sub, okSub]
  const mOk = run(abbI, abbS)
  expect([ec(mOk), has(mOk, okText), isContinuedStop(stopOf(mOk)!)]).toEqual([0, false, true])
  expect([rfOf(mOk), ...rep(abbI, abbS)]).toEqual([undefined, true, true])
  // Separate client refusals, ambiguous attempts, post-work boundary, successful note, usage-limit isolation.
  const cSub = (id: string, dispatchState?: 'accepted') =>
    cs(id, { origin: 'client', ...(dispatchState && { dispatchState }) })
  const cli = run([um('u1', 1), er('gu1', 2), um('u2', 3), er('gu2', 4)], [cSub('u1'), cSub('u2')])
  const ambI = [ci('am', 1), er('ga1', 2), er('ga2', 3), ci('am2', 4)]
  const amb = run(ambI, [cs('am'), cs('am2', { dispatchState: 'accepted' })])
  const wrk = run([ci('a', 1), aErr, um('u', 3), ci('b2', 4)], [aSub, cSub('u', 'accepted'), okSub])
  expect([ec(cli), ec(amb), Boolean(rfOf(wrk))]).toEqual([2, 2, true])
  expect(isContinuedStop(stopOf(run([nr('ok', okText, 1)], []))!)).toBe(true)
  expect(latestNativeChatUsageLimitCut([...baseI, ci('u', 1)], [...baseS, cs('u')])).toBeNull()
})
