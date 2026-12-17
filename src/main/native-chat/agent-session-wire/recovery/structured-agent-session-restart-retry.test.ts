import { resolveClaudeAcquisitionLaunch } from '../../../claude/structured/launch/claude-structured-acquisition-launch'
import * as adapterErrors from '../providers/structured-agent-session-adapter-errors'
import * as accountHome from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { refusedBy } from './structured-agent-session-continuation-verdict'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import { AGENT_SESSION_RESTART_CONTINUATION_REFUSED_NOTE as REFUSED } from '../../../../shared/agent-session/lifecycle/stopping/agent-session-restart-continuation'
import { afterEach, expect, it, vi } from 'vitest'
import * as data from '../host/testing/structured-agent-session-host-test-data.test-fixture'
import * as rigFixture from '../host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { createRestartHarness } from './structured-agent-session-restart-harness.test-fixture'
import { STRUCTURED_AGENT_SESSION_RESUME_CONCURRENCY as SLOTS } from './structured-agent-session-restart-resume-runner'

const fakeTimers = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
const defer = () => Promise.withResolvers<void>()
const home = (n: string) => ({
  variable: 'CLAUDE_CONFIG_DIR' as const,
  path: `/private-fixture/claude-${n}`
})
const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const nextTick = () => new Promise((r) => setImmediate(r))
type Harness = Awaited<ReturnType<typeof createRestartHarness>>
const openRigs: Awaited<ReturnType<typeof rigFixture.createQueuedMessageTestRig>>[] = []
afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(openRigs.splice(0).map((r) => r.dispose()))
})
async function startAuto(
  input: Parameters<typeof createRestartHarness>[0],
  opts?: { follows?: boolean; ids?: readonly string[]; before?: (h: Harness) => void }
) {
  const h = await createRestartHarness(input, opts?.follows ?? true)
  fakeTimers()
  opts?.before?.(h)
  await h.restartResume.continueAfterRestart(opts?.ids, 'launch', undefined, { automatic: true })
  return h
}
async function statusNotes(h: Harness, id: string, text?: string) {
  const { result } = await h.byId.get(id)!.journal.history({ direction: 'tail', limit: 20 })
  return result.ok
    ? result.page.items.filter((i) => i.body.kind === 'status' && (!text || i.body.text === text))
    : []
}
async function sendLive(rig: (typeof openRigs)[number], text: string, sessionId?: string) {
  const sent = rig.send(text, undefined, sessionId ? { sessionId } : undefined)
  expect(await sent.result).toMatchObject({ ok: true })
  await eventually(() =>
    expect(rig.dispatch.mock.calls.some(([c]) => c.clientMessageId === sent.id)).toBe(true)
  )
}

async function claudeRetryRig(opts?: {
  fail?: (n: number) => boolean
  home?: () => accountHome.AgentSessionAccountHome
  onHome?: () => Promise<void>
}) {
  let [attempts, spawns] = [0, 0]
  const fences: (accountHome.AgentSessionAccountHome | undefined)[] = []
  const cur = () => opts?.home?.() ?? home('a')
  const rig = await rigFixture.createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    recoveryCapsule: true,
    acquiredAccountHome: () => cur(),
    hostDeps: { launchAccountHome: async () => (await opts?.onHome?.(), cur()) },
    wrapAdapter: (scripted) => ({
      ...scripted,
      acquire: async (input) => {
        fences.push(input.accountFence)
        if ((opts?.fail ?? ((n) => n === 2))(++attempts)) {
          throw new Error('temporarily offline')
        }
        if (
          input.accountFence &&
          !accountHome.agentSessionAccountHomesEqual(cur(), input.accountFence)
        ) {
          throw adapterErrors.launchAccountFencedError()
        }
        return ((spawns += 1), scripted.acquire(input))
      }
    })
  })
  openRigs.push(rig)
  await sendLive(rig, 'finish the task')
  await rig.quitRestartHostProcess()
  const offers = (await rig.restartOffers()).length
  fakeTimers()
  const rr = rig.host.restartResume
  await rr.continueAfterRestart(undefined, 'launch', undefined, { automatic: true })
  const init = [offers, Boolean(rr.startRetryResult(data.HOST_TEST_SESSION)), attempts, spawns]
  expect(init).toEqual([1, true, 2, 1])
  return { rig, fences, attempts: () => attempts, spawns: () => spawns }
}

it('keeps the newer teardown without publishing a superseded failure', async () => {
  const id = 'chat-worker'
  const { capsule, byId } = await createRestartHarness({
    sessions: [{ sessionId: id, behavior: 'accept' }],
    answerWaitMs: 500
  })
  const marker = byId.get(id)!.marker
  const now = marker.recordedAt + 100
  const replacement = { ...marker, teardownId: 'next', recordedAt: now }
  await capsule.beginResume([id], 'first', now)
  await capsule.record([replacement], now)
  const filed = await capsule.failResume(
    'first',
    [
      {
        sessionId: id,
        failedAt: now,
        outcome: 'refused',
        reason: 'offline',
        latestPrompt: '',
        latestUserItemId: null
      }
    ],
    now
  )
  expect(await capsule.list(now)).toEqual([replacement])
  expect(await capsule.listFailed(now)).toEqual([])
  expect(filed.size).toBe(0)
})

// Fifty real SQL journals open and durably settle two waves on slow CI disks.
it('reserves the whole fleet once per wave and drops pending reports at quit', async () => {
  const sessions = Array.from({ length: 50 }, (_, i) => ({
    sessionId: `chat-worker-${i}`,
    behavior: 'offline' as const
  }))
  let reservations!: ReturnType<typeof vi.spyOn>
  const { restartResume, attempts, byId } = await startAuto(
    { sessions, answerWaitMs: 500 },
    { before: (h) => (reservations = vi.spyOn(h.capsule, 'beginResume')) }
  )
  const results = sessions.map(({ sessionId }) => restartResume.startRetryResult(sessionId))
  await tick(60_000)
  await restartResume.drain()
  const sizes = reservations.mock.calls.map(([ids]: [readonly string[]]) => ids?.length)
  const clear = [...byId.values()].every((v) => !v.entry.restartResume)
  expect([attempts.length, clear, sizes]).toEqual([100, true, [50, 50]])
  restartResume.dispose()
  expect(await Promise.all(results)).toEqual(sessions.map(() => true))
  await tick(180_000)
  expect(attempts).toHaveLength(100)
}, 60_000)

it.each(
  'file dismiss stop takeover named all reserve account race late-stop sibling late-sibling'.split(
    ' '
  )
)('settles restart after %s', async (action) => {
  const id = 'chat-worker'
  let manual: Promise<unknown> | undefined
  const sibling = action === 'sibling' || action === 'late-sibling'
  const sessions = (sibling ? [id, 'chat-other'] : [id]).map((sessionId) => ({
    sessionId,
    behavior: 'offline' as const,
    delayMs: 0
  }))
  let h!: Harness
  await startAuto(
    {
      sessions,
      answerWaitMs: sibling ? 120_000 : 500,
      onPublishStatus: (key, phase) => {
        const hit =
          (action === 'sibling' && key === id && h.attempts.length >= 2) ||
          (action === 'takeover' && h.attempts.length === 1)
        if (!manual && phase === 'queued' && hit) {
          manual = h.restartResume.continueAfterRestart([id], 'manual')
        }
      }
    },
    {
      before: (x) => {
        h = x
        if (action === 'file') {
          vi.spyOn(x.capsule, 'failResume').mockRejectedValueOnce(new Error('disk'))
        }
      }
    }
  )
  const { restartResume: host, capsule, attempts, byId, behaviors } = h
  const disk = (m: 'dismiss' | 'beginResume') =>
    vi.spyOn(capsule, m).mockRejectedValueOnce(new Error('disk'))
  if (sibling) {
    behaviors.set('chat-other', 'hang').set(id, 'accept')
    if (action === 'late-sibling') {
      h.otherAccount.add(id)
    }
    const done = host.startRetryResult(id)
    await tick(60_000)
    if (action === 'late-sibling') {
      await vi.waitFor(() => expect(h.activeSettlementWaits()).toBeGreaterThan(0))
      manual = host.continueAfterRestart([id], 'manual')
    }
    await vi.waitFor(() => expect(attempts).toHaveLength(4), { timeout: 3000 })
    expect([h.activeSettlementWaits() > 0, await done]).toEqual([true, true])
    await manual
    expect(byId.get(id)!.entry.restartResume).toBeUndefined()
    await tick(120_001)
    await host.drain()
    expect(byId.get('chat-other')!.entry.restartResume).toBeUndefined()
    return
  }
  if (action === 'dismiss') {
    disk('dismiss')
    await expect(host.dismiss([id])).rejects.toThrow('disk')
  } else if (action === 'stop') {
    host.cancelStartRetry(id)
  } else if (action === 'reserve') {
    disk('beginResume')
    await expect(host.continueAfterRestart([id], 'manual')).rejects.toThrow('disk')
  } else if (action === 'late-stop') {
    const done = host.startRetryResult(id)
    behaviors.set(id, 'accept')
    const read = h.store.getRecord.bind(h.store)
    const hook = () =>
      vi
        .spyOn(h.store, 'getRecord')
        .mockImplementationOnce((k) => (queueMicrotask(() => host.cancelStartRetry(id)), read(k)))
    vi.spyOn(h.otherAccount, 'has').mockImplementationOnce(() => (hook(), false))
    await tick(60_000)
    await host.drain()
    expect([await done, attempts]).toEqual([false, [id]])
    expect(byId.get(id)!.entry.restartResume).toBeUndefined()
  }
  if (['file', 'stop', 'reserve', 'late-stop'].includes(action)) {
    expect(host.startRetryResult(id)).toBeUndefined()
    await vi.waitFor(async () => expect(await statusNotes(h, id, REFUSED)).toHaveLength(1))
    return
  }
  const done = host.startRetryResult(id)
  if (action !== 'takeover') {
    behaviors.set(id, 'accept')
  }
  if (action === 'race') {
    const gate = defer()
    vi.spyOn(capsule, 'list').mockImplementationOnce(() => gate.promise.then(() => []))
    const first = host.continueAfterRestart([id], 'one')
    const second = await host.continueAfterRestart([id], 'two')
    gate.resolve()
    await first
    expect(second.skipped).toEqual([id])
  } else if (action === 'account') {
    vi.spyOn(capsule, 'dismiss').mockImplementationOnce(
      async () => (h.otherAccount.add(id), { count: 0, abandoned: [] })
    )
    vi.spyOn(h.otherAccount, 'has').mockImplementationOnce(
      () => (void host.dismiss(['other']), false)
    )
    await tick(60_000)
    expect([await done, attempts.length]).toEqual([false, 1])
    return
  } else if (action === 'named' || action === 'all') {
    await host.continueAfterRestart(action === 'named' ? [id] : undefined, 'person')
    expect(await done).toBe(true)
  }
  await tick(60_000)
  if (action === 'takeover') {
    await vi.waitFor(() => expect(manual).toBeDefined())
    expect(await manual).toMatchObject({ continued: [{ sessionId: id, outcome: 'refused' }] })
  }
  expect(await done).toBe(action !== 'takeover')
  await tick(180_000)
  expect(attempts).toHaveLength(2)
})

it('only retries automatic starts before handover, delivers after 135s outage, and exhausts after 2 waves', async () => {
  const { restartResume, attempts, behaviors, byId, otherAccount } = await startAuto({
    sessions: [
      ...'worker exhaust dismissed stopped account person manual'.split(' ').map((k) => ({
        sessionId: `chat-${k}`,
        behavior: 'offline' as const,
        ...(k === 'worker' ? { delayMs: 0 } : {})
      })),
      { sessionId: 'chat-handed', behavior: 'reject', delayMs: 0 },
      { sessionId: 'chat-unknown', behavior: 'unknown' },
      { sessionId: 'chat-delivered', behavior: 'accept', delayMs: 0 }
    ],
    answerWaitMs: 500
  })
  expect(attempts).toHaveLength(10)
  otherAccount.add('chat-account')
  const res = (s: string) => restartResume.startRetryResult(`chat-${s}`)
  const [result, dismissed, stopped] = [res('worker'), res('dismissed'), res('stopped')]
  const exhaustDone: boolean[] = []
  const exhaust = res('exhaust')?.then((v) => exhaustDone.push(v))
  const person = byId.get('chat-person')!
  await person.journal.appendSubmission({
    clientMessageId: 'personal-message',
    payloadFingerprint: 'personal',
    body: data.hostTestMessage('do something else'),
    fence: person.fence,
    handoverRecorded: true,
    origin: 'client'
  })
  await person.journal.resolveDispatch({
    clientMessageId: 'personal-message',
    state: 'rejected',
    ...agentSessionFailureWords(agentSessionFailureFact('startFailed'), { surface: 'rejection' }),
    fence: person.fence
  })
  await restartResume.dismiss(['chat-dismissed'])
  restartResume.cancelStartRetry('chat-stopped')
  await restartResume.continueAfterRestart(['chat-manual'], 'person')
  expect([await dismissed, await stopped]).toEqual([false, false])
  attempts.length = 0
  await tick(59_999)
  expect(attempts).toEqual([])
  await tick(1)
  const worker = byId.get('chat-worker')!
  await restartResume.drain()
  expect(attempts).toEqual(['chat-worker', 'chat-exhaust'])
  expect([worker.entry.restartResume, exhaustDone]).toEqual([undefined, []])
  await tick(75_000)
  behaviors.set('chat-worker', 'accept')
  expect(attempts).toEqual(['chat-worker', 'chat-exhaust'])
  await tick(105_000)
  await restartResume.drain()
  await exhaust
  expect(attempts).toEqual(['chat-worker', 'chat-exhaust', 'chat-worker', 'chat-exhaust'])
  expect([worker.entry.restartResume, await result, exhaustDone]).toEqual([
    undefined,
    true,
    [false]
  ])
  await tick(600_000)
  const wSub = (await worker.journal.reads.submission(worker.clientMessageId!))?.dispatchState
  const pSub = (await person.journal.reads.submission('personal-message'))?.dispatchState
  const failed = (await restartResume.listFailures()).some((r) => r.sessionId === 'chat-worker')
  expect([attempts.length, wSub, failed, pSub]).toEqual([4, 'accepted', false, 'rejected'])
})

it('leaves an outdated CLI for the person to update', () => {
  const rejection = agentSessionFailureFact('startFailed', {
    refusal: {
      code: 'agent_session_operation_invalid',
      details: {
        reason: 'attachFailed',
        agentInstallation: { agent: 'claude', installedVersion: '1.0.0', minimumVersion: '2.0.0' }
      }
    }
  })
  expect(
    refusedBy('chat', { dispatchState: 'rejected', handoverRecorded: true, rejection })
      .transientStart
  ).toBeUndefined()
})

it('leaves invalid launch arguments for manual correction', () => {
  const rejection = agentSessionFailureFact('restartFailed', {
    argumentProblem: { agent: 'Claude', option: '--model', problem: 'missingValue' }
  })
  expect(
    refusedBy('chat', { dispatchState: 'rejected', handoverRecorded: true, rejection })
      .transientStart
  ).toBeUndefined()
})

it.each([true, false])(
  'fences retry launch only when desktop follows selection (%s)',
  async (follows) => {
    const h = await startAuto(
      { sessions: [{ sessionId: 'chat-worker', behavior: 'offline' }], answerWaitMs: 500 },
      { follows }
    )
    const j = h.byId.get('chat-worker')!.journal
    const append = j.appendSubmission.bind(j)
    let checked: unknown
    vi.spyOn(j, 'appendSubmission').mockImplementationOnce(async (input) => {
      const res = await append(input)
      if (follows) {
        h.otherAccount.add('chat-worker')
      }
      const accountFence = h.restartResume.retryAccount('chat-worker', input.clientMessageId)
      const deps = {
        resolveLaunch: async () => ({
          claudeConfigDir: '/home/dev/other',
          cliFlag: async () => false
        })
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Empty registries reach the account check before spawn.
      const arg = {
        input: { identity: { sessionId: 'chat-worker' }, accountFence },
        deps,
        sessions: new Map(),
        exits: new Map(),
        callbacks: {},
        acquisitions: { assertCurrent() {} }
      } as unknown as Parameters<typeof resolveClaudeAcquisitionLaunch>[0]
      checked = follows
        ? await resolveClaudeAcquisitionLaunch(arg).then(
            () => false,
            adapterErrors.isLaunchAccountFenced
          )
        : accountFence
      return res
    })
    await tick(60_000)
    await h.restartResume.drain()
    const got = [h.attempts.length, checked, h.byId.get('chat-worker')!.entry.restartResume]
    expect(got).toEqual([2, follows || undefined, undefined])
  }
)

it.each([
  ['live', 3, 1, home('a')],
  ['expired', 4, 2, home('a')],
  ['other-child', 3, 2, undefined]
] as const)('keeps the captured retry account fence (%s)', async (mode, n, sp, fence) => {
  let [current, cardId, handoffId, step] = [home('a'), '', '', 0]
  const [[hold, go], earlier] = [[defer(), defer()], 'waiting-ahead-of-retry']
  const { rig, fences, attempts, spawns } = await claudeRetryRig({
    home: () => current,
    onHome: async () => {
      if (step === 1 && ++step) {
        const body = data.hostTestMessage('waiting')
        await qm.queuedMessages.insert({ messageId: earlier, body, deliveryMode: 'queue' })
      } else if (mode === 'expired' && step === 2 && cardId) {
        if ((await rig.handoff(cardId))?.handedOverAt) {
          step = 3
          hold.resolve()
          await go.promise
        }
      }
    }
  })
  const qm = ((step = 1), rig.journal())
  if (mode !== 'live') {
    const providerIdentity = { provider: 'claude' as const, sessionId: 't', uuid: 'u' }
    rig.dispatch.mockResolvedValueOnce({ state: 'accepted', providerIdentity })
  }
  const claim = qm.claimAutomaticSubmission.bind(qm)
  vi.spyOn(qm, 'claimAutomaticSubmission').mockImplementation(async (...a) => {
    const list = await qm.queuedMessages.list()
    cardId ||= list.find((c) => c.messageId !== earlier)?.messageId ?? ''
    if (step === 2 && mode !== 'expired' && ++step) {
      await (mode === 'live' ? qm.queuedMessages.withdraw([earlier]) : undefined)
      current = home('b')
    }
    return claim(...a)
  })
  vi.advanceTimersByTime(60_000)
  if (mode === 'expired') {
    await (await hold.promise, tick(120_000))
    await rig.host.restartResume.drain()
    expect(rig.host.restartResume.startRetryResult(data.HOST_TEST_SESSION)).toBeUndefined()
    current = home('b')
    go.resolve()
  }
  await eventually(async () => {
    const h = cardId ? await rig.handoff(cardId) : undefined
    expect([h?.dispatchState, h?.rejection?.kind, h?.clientMessageId !== cardId]).toEqual([
      'rejected',
      'accountSwitchInProgress',
      true
    ])
    handoffId = h!.clientMessageId
  })
  const sent = rig.dispatch.mock.calls.some(([c]) => c.clientMessageId === handoffId)
  expect([attempts(), spawns(), fences[n - 1], sent]).toEqual([n, sp, fence, false])
})

it('drains in-flight retry wave capsule writes before record-resume-markers on host teardown', async () => {
  const { rig, attempts } = await claudeRetryRig({ fail: (n) => n === 2 || n === 3 })
  const capsule = rig.host.deps.recoveryCapsule!
  const events: string[] = []
  let [flushed, afterFlush] = [false, 0]
  const [settling, release, phase] = [defer(), defer(), defer()]
  const listFailed = capsule.listFailed.bind(capsule)
  vi.spyOn(capsule, 'listFailed').mockImplementation(async (...a) => {
    if (attempts() === 3) {
      settling.resolve()
      await release.promise
    }
    return listFailed(...a)
  })
  const drain = rig.host.restartResume.drain
  vi.spyOn(rig.host.restartResume, 'drain').mockImplementation(() => (phase.resolve(), drain()))
  const fail = capsule.failResume.bind(capsule)
  vi.spyOn(capsule, 'failResume').mockImplementation(
    async (...a) => ((afterFlush += Number(flushed)), events.push('fail'), fail(...a))
  )
  const rb = capsule.rollbackResume.bind(capsule)
  vi.spyOn(capsule, 'rollbackResume').mockImplementation(
    async (...a) => ((afterFlush += Number(flushed)), events.push('rollback'), rb(...a))
  )
  const rec = capsule.record.bind(capsule)
  vi.spyOn(capsule, 'record').mockImplementation(
    async (...a) => (phase.resolve(), events.push('record'), rec(...a))
  )
  vi.advanceTimersByTime(60_000)
  await settling.promise
  const flush = rig.host.flushAllStreamedEvents().then(() => (flushed = true))
  try {
    await phase.promise
    expect([flushed, events]).toEqual([false, []])
  } finally {
    release.resolve()
  }
  await flush
  expect([events, afterFlush]).toEqual([['fail', 'rollback', 'record'], 0])
})

it('short-circuits an aborted retry wave before clearing teardown witnesses, reserving or sending', async () => {
  const { rig, attempts } = await claudeRetryRig()
  const liveId = 'session-live'
  const params = data.hostTestAttachParams(null, {
    envelope: {
      ...data.hostTestAttachParams(null).envelope,
      sessionId: liveId,
      clientOperationId: data.hostTestOperationId()
    }
  })
  expect(await rig.host.attach(rigFixture.QUEUED_RIG_CALLER, params)).toMatchObject({ ok: true })
  await sendLive(rig, 'keep working', liveId)
  const capsule = rig.host.deps.recoveryCapsule!
  const beginResume = vi.spyOn(capsule, 'beginResume')
  vi.advanceTimersByTime(60_000)
  await rig.host.flushAllStreamedEvents()
  const listed = await capsule.list(data.HOST_TEST_NOW)
  expect([beginResume.mock.calls.length, attempts()]).toEqual([0, 3])
  expect(listed).toEqual([expect.objectContaining({ sessionId: liveId })])
})

it.each(['slow-handover', 'hang', 'admission'] as const)(
  'aborts on dispose during %s without filing unconfirmed or notes',
  async (phase) => {
    const id = 'chat-worker'
    const manualIds =
      phase === 'admission' ? Array.from({ length: SLOTS }, (_, i) => `chat-manual-${i}`) : []
    const sessions = [
      ...manualIds.map((sessionId) => ({ sessionId, behavior: 'slow-handover' as const })),
      { sessionId: id, behavior: 'offline' as const, delayMs: 0 }
    ]
    const h = await startAuto({ sessions, answerWaitMs: 120_000 }, { ids: [id] })
    let manual: Promise<unknown> | undefined
    if (phase === 'admission') {
      vi.advanceTimersByTime(59_999)
      manual = h.restartResume.continueAfterRestart(manualIds, 'manual')
      await vi.waitFor(() => expect(h.activeSettlementWaits()).toBe(SLOTS))
      vi.advanceTimersByTime(1)
      await nextTick()
    } else {
      h.behaviors.set(id, phase)
      vi.advanceTimersByTime(60_000)
      const waits = () =>
        phase === 'slow-handover' ? h.activeSettlementWaits() : h.answeredSettlementWaits.get(id)
      await vi.waitFor(() => expect(waits()).toBe(1))
    }
    h.restartResume.dispose()
    await Promise.all([h.restartResume.drain(), manual])
    vi.clearAllTimers()
    const tried = h.attempts.filter((s) => s === id).length
    expect([h.activeSettlementWaits(), await statusNotes(h, id), tried]).toEqual([
      0,
      [],
      phase === 'admission' ? 1 : 2
    ])
    expect(await h.restartResume.listFailures()).toEqual([
      expect.objectContaining({ sessionId: id, outcome: 'refused' })
    ])
  }
)
