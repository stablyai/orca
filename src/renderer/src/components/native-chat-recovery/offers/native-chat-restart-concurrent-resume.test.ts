import { expect, it, vi } from 'vitest'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { createNativeChatRestartOccurrence } from './native-chat-restart-occurrence'
import { startRestartContinue } from './native-chat-restart-action-turn'
import { resumeRunFailures } from '../runs/native-chat-resume-run-view'
import { resumeToastView } from '../toast/native-chat-resume-toast-view'
import type { ResumeCandidate } from '../tree/native-chat-resume-on-restart-grouping'

// The real occurrence, host-offer adapter, chunk runner and run model; only the host RPC is scripted.
vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: vi.fn()
}))
vi.mock('./native-chat-launch-resume-decision', () => ({
  markNativeChatLaunchResumeDecided: () => {}
}))
vi.mock('@/runtime/native-chat/status/structured-agent-session-status-feed', () => ({
  getStructuredAgentSessionStatusFeed: () => ({
    subscribe: () => () => {},
    activate: () => () => {},
    getSnapshot: () => new Map()
  })
}))

function cut(sessionId: string): ResumeCandidate {
  return {
    sessionId,
    workspaceId: 'example-workspace',
    agent: 'claude',
    trigger: 'update',
    latestPrompt: 'Resume this work',
    recordedAt: 1
  }
}

/** Scripts the host: each restartContinue waits until the test answers it. */
function scriptHost(initial: ResumeCandidate[]) {
  const host: {
    sessions: ResumeCandidate[]
    requests: unknown[]
    reads: number
    /** When set, host reads wait on it. */
    heldRead: PromiseWithResolvers<void> | null
    replies: PromiseWithResolvers<unknown>[]
  } = { sessions: initial, requests: [], reads: 0, heldRead: null, replies: [] }
  vi.mocked(callStructuredAgentSession).mockImplementation(async (_target, method, params) => {
    if (method === 'agentSession.restartContinue') {
      host.requests.push(params)
      const reply = Promise.withResolvers<unknown>()
      host.replies.push(reply)
      return reply.promise
    }
    if (method === 'agentSession.restartResumable') {
      host.reads += 1
      await host.heldRead?.promise
      return { sessions: host.sessions }
    }
    if (method === 'agentSession.restartResumableDismiss') {
      return {}
    }
    throw new Error(`Unexpected method ${method}`)
  })
  return host
}

it("resumes a second chat while the first still waits on its provider, and keeps a third's Resume", async () => {
  const host = scriptHost([cut('a'), cut('b'), cut('c')])
  const store = createNativeChatRestartOccurrence({ kind: 'local' }, 'local', new Set())
  try {
    await store.readNativeChatRestartOffer()
    const resumeA = store.continueNativeChatRestartOffer(['a'])
    // A's provider has not answered; B's Resume is sent at once, and A's repeat is not sent again.
    expect(startRestartContinue(store, ['b'])).toBe('accepted')
    expect(startRestartContinue(store, ['a'])).toBe('busy')
    expect(host.requests).toEqual([{ sessionIds: ['a'] }, { sessionIds: ['b'] }])
    expect(store.getNativeChatRestartResuming()).toEqual(['a', 'b'])

    // C, untouched, still needs the person and keeps its own Resume while A and B resume.
    const offer = store.getNativeChatRestartOffer()
    const run = store.getNativeChatRestartRun()
    const view = resumeToastView(
      run,
      offer.candidates,
      resumeRunFailures(run, offer.failed, offer.candidates)
    )
    expect(view.rows.find((row) => row.candidate.sessionId === 'c')).toEqual({
      candidate: cut('c'),
      state: 'needs-you'
    })

    // A answers first; the run waits for B, so it reports both once.
    host.replies[0].resolve({
      sessions: [cut('b'), cut('c')],
      continued: [{ sessionId: 'a', outcome: 'continued' }]
    })
    await resumeA
    expect(store.getNativeChatRestartRun()?.inFlight).toBe(true)
    expect(startRestartContinue(store, ['a'])).toBe('busy')

    // B's answer is a snapshot older than A's: it must not bring A back before the host is re-read.
    host.heldRead = Promise.withResolvers<void>()
    const readsBefore = host.reads
    host.replies[1].resolve({
      sessions: [cut('a'), cut('c')],
      continued: [{ sessionId: 'b', outcome: 'continued' }]
    })
    await vi.waitFor(() => expect(store.getNativeChatRestartRun()?.inFlight).toBe(false))
    const settled = store.getNativeChatRestartRun()
    expect(settled?.entries.map((entry) => entry.candidate.sessionId)).toEqual(['a', 'b'])
    expect(settled?.continued).toEqual([
      { sessionId: 'a', outcome: 'continued' },
      { sessionId: 'b', outcome: 'continued' }
    ])
    expect(store.getNativeChatRestartOffer().candidates.map((row) => row.sessionId)).toEqual(['c'])
    expect(startRestartContinue(store, ['a'])).toBe('busy')

    // One host read, once nothing is in flight, decides what is still offered.
    await vi.waitFor(() => expect(host.reads).toBe(readsBefore + 1))
    host.sessions = [cut('c'), cut('d')]
    host.heldRead.resolve()
    host.heldRead = null
    await vi.waitFor(() =>
      expect(store.getNativeChatRestartOffer().candidates.map((row) => row.sessionId)).toEqual([
        'c',
        'd'
      ])
    )
    expect(host.requests).toEqual([{ sessionIds: ['a'] }, { sessionIds: ['b'] }])
  } finally {
    store.dispose()
  }
})

it('keeps an unconfirmed continuation open-only after an idle omission and a missing dismissal receipt', async () => {
  const a = cut('a')
  const b = cut('b')
  const host = scriptHost([a, b])
  const store = createNativeChatRestartOccurrence({ kind: 'local' }, 'local', new Set())
  try {
    await store.readNativeChatRestartOffer()
    const resumeA = store.continueNativeChatRestartOffer(['a'])
    const resumeB = store.continueNativeChatRestartOffer(['b'])
    const expectedRequests = [{ sessionIds: ['a'] }, { sessionIds: ['b'] }]
    expect(host.requests).toEqual(expectedRequests)
    // The request reached the host. Its reservation still omits A when both local actions finish.
    host.sessions = []
    host.replies[0].reject(new Error('Connection closed'))
    await resumeA
    host.replies[1].resolve({ sessions: [], continued: [{ sessionId: 'b', outcome: 'continued' }] })
    await resumeB
    store.markFinishedNativeChatRestartRunShown(store.getNativeChatRestartRun()!)
    store.releaseFinishedNativeChatRestartRun()

    // The reservation rolls back and the host lists A again: still not offered, still not sent.
    host.sessions = [a]
    await store.readNativeChatRestartOffer()
    expect(startRestartContinue(store, ['a'])).toBe('busy')
    // A dismissal whose receipt is missing leaves the mark in place.
    await store.dismissNativeChatRestartOffer(['a'])
    expect(startRestartContinue(store, ['a'])).toBe('busy')
    expect(store.getNativeChatRestartOffer().failed).toMatchObject([
      { sessionId: 'a', outcome: 'unconfirmed' }
    ])
    expect(host.requests).toEqual(expectedRequests)
  } finally {
    store.dispose()
  }
})

it('keeps a chat a reply could not confirm out of Resume once a later run replaces its run', async () => {
  const host = scriptHost([cut('a'), cut('b')])
  const store = createNativeChatRestartOccurrence({ kind: 'local' }, 'local', new Set())
  try {
    await store.readNativeChatRestartOffer()
    const resumeA = store.continueNativeChatRestartOffer(['a'])
    host.replies[0].resolve({
      sessions: [cut('a'), cut('b')],
      continued: [{ sessionId: 'a', outcome: 'unknown' }]
    })
    await resumeA
    const resumeB = store.continueNativeChatRestartOffer(['b'])
    host.replies[1].resolve({ sessions: [cut('a')], continued: [] })
    await resumeB
    expect(
      store.getNativeChatRestartRun()?.entries.map((entry) => entry.candidate.sessionId)
    ).toEqual(['b'])
    expect(store.getNativeChatRestartOffer().failed).toMatchObject([
      { sessionId: 'a', outcome: 'unconfirmed' }
    ])
    expect(startRestartContinue(store, ['a'])).toBe('busy')
    expect(host.requests).toEqual([{ sessionIds: ['a'] }, { sessionIds: ['b'] }])
  } finally {
    store.dispose()
  }
})

it('offers Resume again once the host lists a later cut of a chat a reply could not confirm', async () => {
  const a: ResumeCandidate = { ...cut('a'), work: { kind: 'turn', id: 'turn-1' } }
  const host = scriptHost([a])
  const store = createNativeChatRestartOccurrence({ kind: 'local' }, 'local', new Set())
  const failuresShown = () => {
    const offer = store.getNativeChatRestartOffer()
    return resumeRunFailures(store.getNativeChatRestartRun(), offer.failed, offer.candidates)
  }
  try {
    await store.readNativeChatRestartOffer()
    const resumeA = store.continueNativeChatRestartOffer(['a'])
    host.replies[0].resolve({ sessions: [a], continued: [{ sessionId: 'a', outcome: 'unknown' }] })
    await resumeA

    // The same cut listed again may be the one this request continued: open-only, never resent.
    await store.readNativeChatRestartOffer()
    expect(store.getNativeChatRestartOffer().failed).toMatchObject([
      { sessionId: 'a', outcome: 'unconfirmed' }
    ])
    expect(failuresShown().get('a')).toMatchObject({ outcome: 'unconfirmed' })
    expect(startRestartContinue(store, ['a'])).toBe('busy')

    // A later cut of the chat is a new interruption: offered again while the report still shows.
    const later: ResumeCandidate = { ...a, recordedAt: 2, work: { kind: 'turn', id: 'turn-2' } }
    host.sessions = [later]
    await store.readNativeChatRestartOffer()
    expect(store.getNativeChatRestartOffer()).toMatchObject({ candidates: [later], failed: [] })
    expect(failuresShown().has('a')).toBe(false)
    expect(startRestartContinue(store, ['a'])).toBe('accepted')
    expect(host.requests).toEqual([{ sessionIds: ['a'] }, { sessionIds: ['a'] }])
  } finally {
    store.dispose()
  }
})
