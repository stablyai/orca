import { expect, vi } from 'vitest'
import type { RestartHarnessFactory } from './structured-agent-session-restart-resume-deadline.test'
import { refusedBy } from './structured-agent-session-continuation-verdict'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import { AGENT_SESSION_RESTART_CONTINUATION_REFUSED_NOTE as REFUSED } from '../../../../shared/agent-session/lifecycle/stopping/agent-session-restart-continuation'

export async function fleet(createRestartHarness: RestartHarnessFactory) {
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

export async function recoveryAction(createRestartHarness: RestartHarnessFactory, action: string) {
  const id = 'chat-worker'
  let manual: Promise<unknown> | undefined
  if (action === 'sibling') {
    const pair = await createRestartHarness({
      sessions: [id, 'chat-other'].map((sessionId) => ({
        sessionId,
        behavior: 'offline',
        delayMs: 0
      })),
      answerWaitMs: 120_000,
      onPublishStatus: (key, phase) => {
        if (key === id && phase === 'queued' && pair.attempts.length >= 2 && !manual) {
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
    const done = pair.restartResume.startRetryResult(id)
    await vi.advanceTimersByTimeAsync(60_000)
    try {
      await vi.waitFor(() => expect(pair.attempts).toHaveLength(4), { timeout: 3000 })
      expect(pair.activeSettlementWaits()).toBeGreaterThan(0)
      expect(await done).toBe(true)
      await manual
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
  if (action === 'replacement') {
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
    return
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

export async function outage(createRestartHarness: RestartHarnessFactory) {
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

export async function exhaustion(createRestartHarness: RestartHarnessFactory) {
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

export function outdatedCli() {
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
}
