import { resolveClaudeAcquisitionLaunch } from '../../../claude/structured/launch/claude-structured-acquisition-launch'
import {
  isLaunchAccountFenced,
  launchAccountFencedError
} from '../providers/structured-agent-session-adapter-errors'
import {
  agentSessionAccountHomesEqual,
  type AgentSessionAccountHome
} from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { refusedBy } from './structured-agent-session-continuation-verdict'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import { AGENT_SESSION_RESTART_CONTINUATION_REFUSED_NOTE as REFUSED } from '../../../../shared/agent-session/lifecycle/stopping/agent-session-restart-continuation'
import { expect, it, vi } from 'vitest'
import {
  HOST_TEST_SESSION,
  hostTestMessage
} from '../host/testing/structured-agent-session-host-test-data.test-fixture'
import { createQueuedMessageTestRig } from '../host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { createRestartHarness } from './structured-agent-session-restart-harness.test-fixture'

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

async function fleet() {
  const sessions = Array.from({ length: 50 }, (_, i) => ({
    sessionId: `chat-worker-${i}`,
    behavior: 'offline' as const
  }))
  const { restartResume, capsule, attempts, byId } = await createRestartHarness({
    sessions,
    answerWaitMs: 500
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const reservations = vi.spyOn(capsule, 'beginResume')
  await restartResume.continueAfterRestart(undefined, 'launch', undefined, { automatic: true })
  const results = sessions.map(({ sessionId }) => restartResume.startRetryResult(sessionId))
  await vi.advanceTimersByTimeAsync(60_000)
  await vi.waitFor(
    () => {
      expect(attempts).toHaveLength(100)
      expect([...byId.values()].every((item) => !item.entry.restartResume)).toBe(true)
    },
    { timeout: 20_000 }
  )
  expect(reservations.mock.calls.map(([ids]) => ids?.length)).toEqual([50, 50])
  restartResume.dispose()
  for (const result of results) {
    expect(await result).toBe(true)
  }
  await vi.advanceTimersByTimeAsync(180_000)
  expect(attempts).toHaveLength(100)
}

async function recoveryAction(action: string) {
  const id = 'chat-worker'
  let manual: Promise<unknown> | undefined
  const late = action === 'late-sibling'
  if (late || action === 'sibling') {
    const pair = await createRestartHarness({
      sessions: [id, 'chat-other'].map((sessionId) => ({
        sessionId,
        behavior: 'offline',
        delayMs: 0
      })),
      answerWaitMs: 120_000,
      onPublishStatus: (key, phase) => {
        if (!late && key === id && phase === 'queued' && pair.attempts.length >= 2 && !manual) {
          manual = pair.restartResume.continueAfterRestart([id], 'manual')
        }
      }
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await pair.restartResume.continueAfterRestart(undefined, 'launch', undefined, {
      automatic: true
    })
    pair.behaviors.set('chat-other', 'hang')
    pair.behaviors.set(id, 'accept')
    if (late) {
      pair.otherAccount.add(id)
    }
    const done = pair.restartResume.startRetryResult(id)
    await vi.advanceTimersByTimeAsync(60_000)
    try {
      if (late) {
        await vi.waitFor(() => expect(pair.activeSettlementWaits()).toBeGreaterThan(0))
        manual = pair.restartResume.continueAfterRestart([id], 'manual')
      }
      await vi.waitFor(() => expect(pair.attempts).toHaveLength(4), { timeout: 3000 })
      expect(pair.activeSettlementWaits()).toBeGreaterThan(0)
      expect(await done).toBe(true)
      await manual
      expect(pair.byId.get(id)!.entry.restartResume).toBeUndefined()
    } finally {
      await vi.advanceTimersByTimeAsync(120_001)
      await vi.waitFor(() =>
        expect(pair.byId.get('chat-other')!.entry.restartResume).toBeUndefined()
      )
    }
    return
  }
  const h = await createRestartHarness({
    sessions: [{ sessionId: id, behavior: 'offline', delayMs: 0 }],
    answerWaitMs: 500,
    onPublishStatus: (_, phase) => {
      if (action === 'takeover' && phase === 'queued' && h.attempts.length === 1 && !manual) {
        manual = host.continueAfterRestart([id], 'manual')
      }
    }
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const { restartResume: host, capsule, attempts, byId, behaviors } = h
  if (action === 'file') {
    vi.spyOn(capsule, 'failResume').mockRejectedValueOnce(new Error('disk'))
  }
  await host.continueAfterRestart(undefined, 'launch', undefined, { automatic: true })
  if (action === 'dismiss') {
    vi.spyOn(capsule, 'dismiss').mockRejectedValueOnce(new Error('disk'))
    await expect(host.dismiss([id])).rejects.toThrow('disk')
  }
  if (action === 'stop') {
    host.cancelStartRetry(id)
  }
  if (action === 'reserve') {
    vi.spyOn(capsule, 'beginResume').mockRejectedValueOnce(new Error('disk'))
    await expect(host.continueAfterRestart([id], 'manual')).rejects.toThrow('disk')
  }
  if (action === 'late-stop') {
    const done = host.startRetryResult(id)
    behaviors.set(id, 'accept')
    const read = h.store.getRecord.bind(h.store)
    vi.spyOn(h.otherAccount, 'has').mockImplementationOnce(() => {
      vi.spyOn(h.store, 'getRecord').mockImplementationOnce((key) => {
        queueMicrotask(() => host.cancelStartRetry(id))
        return read(key)
      })
      return false
    })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(await done).toBe(false)
    await vi.waitFor(() => expect(byId.get(id)!.entry.restartResume).toBeUndefined())
    expect(attempts).toEqual([id])
  }
  if (['file', 'stop', 'reserve', 'late-stop'].includes(action)) {
    expect(host.startRetryResult(id)).toBeUndefined()
    await vi.waitFor(async () => {
      const { result } = await byId.get(id)!.journal.history({ direction: 'tail', limit: 20 })
      expect(
        result.ok &&
          result.page.items.filter((i) => i.body.kind === 'status' && i.body.text === REFUSED)
      ).toHaveLength(1)
    })
    return
  }
  const done = host.startRetryResult(id)
  if (action !== 'takeover') {
    behaviors.set(id, 'accept')
  }
  if (action === 'race') {
    const gate = Promise.withResolvers<void>()
    vi.spyOn(capsule, 'list').mockImplementationOnce(async () => {
      await gate.promise
      return []
    })
    const first = host.continueAfterRestart([id], 'one')
    const second = await host.continueAfterRestart([id], 'two')
    gate.resolve()
    await first
    expect(second.skipped).toEqual([id])
  }
  if (action === 'account') {
    vi.spyOn(capsule, 'dismiss').mockImplementationOnce(async () => {
      h.otherAccount.add(id)
      return { count: 0, abandoned: [] }
    })
    vi.spyOn(h.otherAccount, 'has').mockImplementationOnce(() => {
      void host.dismiss(['other'])
      return false
    })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(await done).toBe(false)
    expect(attempts).toHaveLength(1)
    return
  }
  if (action === 'named' || action === 'all') {
    await host.continueAfterRestart(action === 'named' ? [id] : undefined, 'person')
    expect(await done).toBe(true)
  }
  await vi.advanceTimersByTimeAsync(60_000)
  if (action === 'takeover') {
    await vi.waitFor(() => expect(manual).toBeDefined())
    expect(await manual).toMatchObject({ continued: [{ sessionId: id, outcome: 'refused' }] })
  }
  expect(await done).toBe(action !== 'takeover')
  await vi.advanceTimersByTimeAsync(180_000)
  expect(attempts).toHaveLength(2)
}

async function outage() {
  const { restartResume, attempts, behaviors, byId, otherAccount } = await createRestartHarness({
    sessions: [
      { sessionId: 'chat-worker', behavior: 'offline', delayMs: 0 },
      { sessionId: 'chat-dismissed', behavior: 'offline' },
      { sessionId: 'chat-stopped', behavior: 'offline' },
      { sessionId: 'chat-account', behavior: 'offline' },
      { sessionId: 'chat-person', behavior: 'offline' },
      { sessionId: 'chat-manual', behavior: 'offline' },
      { sessionId: 'chat-handed', behavior: 'reject', delayMs: 0 },
      { sessionId: 'chat-unknown', behavior: 'unknown' },
      { sessionId: 'chat-delivered', behavior: 'accept', delayMs: 0 }
    ],
    answerWaitMs: 500
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  await restartResume.continueAfterRestart(undefined, 'launch', undefined, { automatic: true })
  expect(attempts).toHaveLength(9)
  otherAccount.add('chat-account')
  const result = restartResume.startRetryResult('chat-worker')
  const dismissed = restartResume.startRetryResult('chat-dismissed')
  const stopped = restartResume.startRetryResult('chat-stopped')
  const person = byId.get('chat-person')!
  await person.journal.appendSubmission({
    clientMessageId: 'personal-message',
    payloadFingerprint: 'personal',
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'do something else' }] },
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
  expect(await dismissed).toBe(false)
  expect(await stopped).toBe(false)
  attempts.length = 0
  await vi.advanceTimersByTimeAsync(59_999)
  expect(attempts).toEqual([])
  await vi.advanceTimersByTimeAsync(1)
  const worker = byId.get('chat-worker')!
  await vi.waitFor(() => {
    expect(attempts).toEqual(['chat-worker'])
    expect(worker.entry.restartResume).toBeUndefined()
  })
  await vi.advanceTimersByTimeAsync(75_000)
  behaviors.set('chat-worker', 'accept')
  expect(attempts).toEqual(['chat-worker'])
  await vi.advanceTimersByTimeAsync(105_000)
  await vi.waitFor(() => {
    expect(attempts).toEqual(['chat-worker', 'chat-worker'])
    expect(worker.entry.restartResume).toBeUndefined()
  })
  expect(await result).toBe(true)
  await vi.advanceTimersByTimeAsync(600_000)
  expect(attempts).toEqual(['chat-worker', 'chat-worker'])
  const last = await worker.journal.reads.submission(worker.clientMessageId!)
  expect(last?.dispatchState).toBe('accepted')
  const failures = await restartResume.listFailures()
  expect(failures.some((row) => row.sessionId === 'chat-worker')).toBe(false)
  const own = await person.journal.reads.submission('personal-message')
  expect(own?.dispatchState).toBe('rejected')
}

async function exhaustion() {
  const { restartResume, attempts, byId } = await createRestartHarness({
    sessions: [{ sessionId: 'chat-worker', behavior: 'offline' }],
    answerWaitMs: 500
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  await restartResume.continueAfterRestart(undefined, 'launch', undefined, { automatic: true })
  const results: boolean[] = []
  const done = restartResume.startRetryResult('chat-worker')?.then((value) => results.push(value))
  await vi.advanceTimersByTimeAsync(60_000)
  await vi.waitFor(() => {
    expect(attempts).toHaveLength(2)
    expect(byId.get('chat-worker')!.entry.restartResume).toBeUndefined()
  })
  expect(results).toEqual([])
  await vi.advanceTimersByTimeAsync(180_000)
  await done
  expect(results).toEqual([false])
  await vi.advanceTimersByTimeAsync(600_000)
  expect(attempts).toHaveLength(3)
}

// Fifty real SQL journals open and durably settle two waves on slow CI disks.
it(
  'reserves the whole fleet once per wave and drops pending reports at quit',
  () => fleet(),
  60_000
)
it.each([
  'file',
  'dismiss',
  'stop',
  'takeover',
  'named',
  'all',
  'reserve',
  'account',
  'race',
  'late-stop',
  'sibling',
  'late-sibling'
])('settles restart after %s', (action) => recoveryAction(action))
it('only retries automatic starts before handover and delivers once after a 135 second outage', () =>
  outage())
it('keeps the cut pending across both failed starts until retries run out', () => exhaustion())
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

it('fences a cold Claude launch if the selection changes after retry admission', async () => {
  const id = 'chat-worker'
  const { restartResume, byId, otherAccount, attempts } = await createRestartHarness({
    sessions: [{ sessionId: id, behavior: 'offline' }],
    answerWaitMs: 500
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  await restartResume.continueAfterRestart(undefined, 'launch', undefined, { automatic: true })
  const journal = byId.get(id)!.journal
  const append = journal.appendSubmission.bind(journal)
  let fenced = false
  let launchChecked = false
  vi.spyOn(journal, 'appendSubmission').mockImplementationOnce(async (input) => {
    const result = await append(input)
    otherAccount.add(id)
    const accountFence = restartResume.retryAccount(id, input.clientMessageId)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Empty registries and a fresh launch reach the account check before spawn or publication.
    const launch = resolveClaudeAcquisitionLaunch({
      input: { identity: { sessionId: id }, accountFence },
      deps: {
        resolveLaunch: async () => ({
          claudeConfigDir: '/home/dev/other',
          cliFlag: async () => false
        })
      },
      sessions: new Map(),
      exits: new Map(),
      callbacks: {},
      acquisitions: { assertCurrent() {} }
    } as unknown as Parameters<typeof resolveClaudeAcquisitionLaunch>[0])
    fenced = await launch.then(() => false, isLaunchAccountFenced)
    launchChecked = true
    return result
  })
  await vi.advanceTimersByTimeAsync(60_000)
  await vi.waitFor(() => expect(attempts).toHaveLength(2))
  await vi.waitFor(() => expect(byId.get(id)!.entry.restartResume).toBeUndefined())
  expect(launchChecked).toBe(true)
  expect(fenced).toBe(true)
})

it('does not fence a desktop-managed retry to its founding home without a live selection', async () => {
  const id = 'chat-worker'
  const { restartResume, byId, attempts } = await createRestartHarness(
    {
      sessions: [{ sessionId: id, behavior: 'offline' }],
      answerWaitMs: 500
    },
    false
  )
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  await restartResume.continueAfterRestart(undefined, 'launch', undefined, { automatic: true })
  const journal = byId.get(id)!.journal
  const append = journal.appendSubmission.bind(journal)
  const fences: unknown[] = []
  vi.spyOn(journal, 'appendSubmission').mockImplementationOnce(async (input) => {
    fences.push(restartResume.retryAccount(id, input.clientMessageId))
    return append(input)
  })
  await vi.advanceTimersByTimeAsync(60_000)
  await vi.waitFor(() => expect(attempts).toHaveLength(2))
  await vi.waitFor(() => expect(byId.get(id)!.entry.restartResume).toBeUndefined())
  expect(fences).toEqual([undefined])
})

it('keeps the captured retry account fence when a restart-retry continuation is queued as a card', async () => {
  const homeA: AgentSessionAccountHome = {
    variable: 'CLAUDE_CONFIG_DIR',
    path: '/private-fixture/claude-a'
  }
  const homeB: AgentSessionAccountHome = {
    variable: 'CLAUDE_CONFIG_DIR',
    path: '/private-fixture/claude-b'
  }
  let currentHome = homeA
  let acquireAttempts = 0
  let spawns = 0
  let insertWaitingCardOnRetryAdmission: (() => Promise<void>) | undefined
  const seenFences: (AgentSessionAccountHome | undefined)[] = []
  const rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    recoveryCapsule: true,
    hostDeps: {
      launchAccountHome: async () => {
        const insert = insertWaitingCardOnRetryAdmission
        if (insert) {
          insertWaitingCardOnRetryAdmission = undefined
          await insert()
        }
        return currentHome
      }
    },
    wrapAdapter: (scripted) => ({
      ...scripted,
      acquire: async (input) => {
        acquireAttempts += 1
        seenFences.push(input.accountFence)
        if (acquireAttempts === 2) {
          throw new Error('temporarily offline')
        }
        if (input.accountFence && !agentSessionAccountHomesEqual(currentHome, input.accountFence)) {
          throw launchAccountFencedError()
        }
        spawns += 1
        return scripted.acquire(input)
      }
    })
  })
  try {
    const initial = rig.send('finish the task')
    expect(await initial.result).toMatchObject({ ok: true })
    await eventually(() =>
      expect(rig.dispatch.mock.calls.some(([call]) => call.clientMessageId === initial.id)).toBe(
        true
      )
    )
    await rig.quitRestartHostProcess()
    expect(await rig.restartOffers()).toHaveLength(1)

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await rig.host.restartResume.continueAfterRestart(undefined, 'launch', undefined, {
      automatic: true
    })
    const done = rig.host.restartResume.startRetryResult(HOST_TEST_SESSION)
    expect(done).toBeDefined()
    expect(acquireAttempts).toBe(2)
    expect(spawns).toBe(1)

    // Place a waiting card ahead of Wave 1's send-admission while Wave 1 holds the session lane,
    // so send-admission queues the restart-retry continuation as a card.
    const session = rig.host.collaboratorsForTests().sessions.get(HOST_TEST_SESSION)!
    const earlierCardId = 'waiting-ahead-of-retry'
    let cardId = ''
    insertWaitingCardOnRetryAdmission = async () => {
      await session.journal.queuedMessages.insert({
        messageId: earlierCardId,
        body: hostTestMessage('waiting ahead of retry'),
        deliveryMode: 'queue'
      })
    }
    const claim = session.journal.claimAutomaticSubmission.bind(session.journal)
    vi.spyOn(session.journal, 'claimAutomaticSubmission').mockImplementationOnce(
      async (...args) => {
        const cards = await session.journal.queuedMessages.list()
        const retryCard = cards.find((card) => card.messageId !== earlierCardId)
        expect(retryCard).toBeDefined()
        cardId = retryCard!.messageId
        // Withdraw the earlier card and switch Claude accounts before automatic claim starts the retry card.
        await session.journal.queuedMessages.withdraw([earlierCardId])
        currentHome = homeB
        return claim(...args)
      }
    )
    await vi.advanceTimersByTimeAsync(60_000)

    await eventually(async () => {
      expect(cardId).not.toBe('')
    })
    let handoffId = ''
    await eventually(async () => {
      const handoff = await rig.handoff(cardId)
      expect(handoff).toMatchObject({
        dispatchState: 'rejected',
        rejection: expect.objectContaining({ kind: 'accountSwitchInProgress' })
      })
      expect(handoff?.clientMessageId).not.toBe(cardId)
      handoffId = handoff!.clientMessageId
    })
    expect(acquireAttempts).toBe(3)
    expect(seenFences[2]).toEqual(homeA)
    expect(spawns).toBe(1)
    expect(rig.dispatch.mock.calls.some(([call]) => call.clientMessageId === handoffId)).toBe(false)
  } finally {
    vi.useRealTimers()
    await rig.dispose()
  }
})
