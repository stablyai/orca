import { describe, expect, it, vi } from 'vitest'
import type {
  HostAccountSignInProvider,
  HostAccountSignInStatus
} from '../../../../../shared/agent-accounts/host-account-sign-in-types'
import {
  createHostAccountSignInQueue,
  type QueueSignInRow,
  type QueueStopReason
} from './host-account-sign-in-queue'

type Deferred = { resolve: () => void; reject: (err: unknown) => void }
const deferred = (): Deferred & { promise: Promise<void> } => {
  let resolve!: () => void
  let reject!: (err: unknown) => void
  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function createFakeHost() {
  let inFlight = 0
  let maxConcurrent = 0
  let hostCheck: { ok: true } | { ok: false; reason: QueueStopReason } = { ok: true }
  let hostSelection: Record<HostAccountSignInProvider, string | null> = {
    claude: null,
    codex: null
  }
  let hostRev: Record<HostAccountSignInProvider, number> = { claude: 1, codex: 1 }
  const rowStates = new Map<string, 'pending' | 'done' | 'removed' | 'unsupported'>()
  const prompts = new Map<HostAccountSignInProvider, HostAccountSignInStatus | null>()
  const promptListeners = new Set<() => void>()
  const flows = new Map<string, Deferred>()
  const started: string[] = []
  let cancelResult: boolean | 'throw' = true
  const cancelCalls: HostAccountSignInProvider[] = []
  const submittedCodes: string[] = []

  const setPrompt = (
    provider: HostAccountSignInProvider,
    status: HostAccountSignInStatus | null
  ) => {
    prompts.set(provider, status)
    for (const l of promptListeners) {
      l()
    }
  }

  const makeQueue = () =>
    createHostAccountSignInQueue({
      environmentId: 'env-1',
      checkHost: () => hostCheck,
      checkRow: (r) => rowStates.get(r.accountId) ?? 'pending',
      signIn: async (provider, accountId) => {
        inFlight += 1
        maxConcurrent = Math.max(maxConcurrent, inFlight)
        expect(inFlight).toBe(1)
        started.push(`${provider}:${accountId}`)
        const d = deferred()
        flows.set(accountId, d)
        try {
          await d.promise
          rowStates.set(accountId, 'done')
        } finally {
          inFlight -= 1
        }
      },
      submitCode: async (_provider, code) => {
        submittedCodes.push(code)
      },
      cancel: async (provider) => {
        cancelCalls.push(provider)
        if (cancelResult === 'throw') {
          throw new Error('cancel timed out')
        }
        return cancelResult
      },
      readPrompt: (provider) => prompts.get(provider) ?? null,
      subscribePrompt: (l) => {
        promptListeners.add(l)
        return () => promptListeners.delete(l)
      },
      applyDeferredSelection: async (intent) => {
        if (
          hostSelection[intent.provider] !== null ||
          hostRev[intent.provider] !== intent.selectionRevision
        ) {
          return false
        }
        hostSelection[intent.provider] = intent.targetAccountId
        hostRev[intent.provider] += 1
        return true
      }
    })

  return {
    makeQueue,
    flows,
    started,
    cancelCalls,
    submittedCodes,
    setPrompt,
    rowStates,
    getMaxConcurrent: () => maxConcurrent,
    getSelection: () => hostSelection,
    bumpRev: (p: HostAccountSignInProvider) => {
      hostRev[p] += 1
    },
    setHostCheck: (next: typeof hostCheck) => {
      hostCheck = next
    },
    setCancelResult: (next: boolean | 'throw') => {
      cancelResult = next
    }
  }
}

const rows: QueueSignInRow[] = [
  { provider: 'claude', accountId: 'c1', expectedIdentity: 'one@example.test' },
  { provider: 'claude', accountId: 'c2', expectedIdentity: 'two@example.test' },
  { provider: 'codex', accountId: 'x1', expectedIdentity: 'alpha@example.test' },
  { provider: 'codex', accountId: 'x2', expectedIdentity: 'beta@example.test' }
]

const flush = () => new Promise((r) => setTimeout(r, 0))

describe('host account sign-in queue', () => {
  it('enforces max concurrency 1, survives remount, handles Skip during start, late success, mismatch retry, device denial, and deferred selection', async () => {
    const host = createFakeHost()
    const queue = host.makeQueue()
    const unsub = queue.subscribe(vi.fn())

    const run = queue.start(rows, [
      { provider: 'claude', targetAccountId: 'c2', selectionRevision: 1 },
      { provider: 'codex', targetAccountId: 'x2', selectionRevision: 1 }
    ])
    // Competing run rejected while active.
    await expect(queue.start(rows)).rejects.toThrow(/already running/)
    await flush()

    // Remount: unsubscribe all listeners while prompt updates, then resubscribe and read live prompt.
    unsub()
    host.setPrompt('claude', {
      flowId: 'f1',
      provider: 'claude',
      phase: 'waiting',
      revision: 1
    })
    const resub = vi.fn()
    queue.subscribe(resub)
    expect(queue.getSnapshot().current?.accountId).toBe('c1')
    expect(queue.getSnapshot().prompt?.phase).toBe('waiting')
    await queue.submitCode('fake-code-1')
    expect(host.submittedCodes).toEqual(['fake-code-1'])

    // Skip during start: cancel reply alone does NOT start c2 until c1 settles.
    await queue.skip()
    await flush()
    expect(host.started).toEqual(['claude:c1'])
    host.flows.get('c1')!.reject(new Error('cancelled'))
    await flush()
    expect(host.started).toEqual(['claude:c1', 'claude:c2'])

    // Late success: skip c2, then c2 resolves before cancel kills it -> counts as succeeded and applies deferred selection!
    await queue.skip()
    host.flows.get('c2')!.resolve()
    await flush()
    expect(queue.getSnapshot().settled).toEqual({ succeeded: 1, skipped: 1, failed: 0 })
    expect(host.getSelection().claude).toBe('c2')

    // Device denial on x1: records failure, continues to x2.
    host.flows.get('x1')!.reject(new Error('Device code authorization is disabled'))
    await flush()
    expect(queue.getSnapshot().failures.x1).toMatch(/Device code/)

    // Intervening selection on Codex bumps hostRev -> deferred selection for x2 must NOT switch.
    host.bumpRev('codex')
    host.flows.get('x2')!.resolve()
    await run
    expect(queue.getSnapshot().status).toBe('completed')
    expect(queue.getSnapshot().settled).toEqual({ succeeded: 2, skipped: 1, failed: 1 })
    expect(host.getSelection().codex).toBeNull()
    expect(host.getMaxConcurrent()).toBe(1)

    // Retry x1: first attempt hits identity mismatch, second retry succeeds and clears failure.
    const retry1 = queue.retry('x1')
    await flush()
    host.flows.get('x1')!.reject(new Error('Signed in as wrong@example.test'))
    await retry1
    expect(queue.getSnapshot().failures.x1).toMatch(/wrong@example\.test/)

    const retry2 = queue.retry('x1')
    await flush()
    host.flows.get('x1')!.resolve()
    await retry2
    expect(queue.getSnapshot().failures.x1).toBeUndefined()
  })

  it('handles Cancel, owner loss, and restart without stale switches or auto-replay', async () => {
    const host = createFakeHost()
    const q1 = host.makeQueue()
    const run1 = q1.start(rows.slice(0, 2), [
      { provider: 'claude', targetAccountId: 'c1', selectionRevision: 1 }
    ])
    await flush()
    // Cancel clears tail and drops deferred selection even if c1 finishes late.
    await q1.cancel()
    host.flows.get('c1')!.resolve()
    await run1
    expect(q1.getSnapshot().status).toBe('stopped')
    expect(q1.getSnapshot().stopReason).toBe('cancelled')
    expect(host.started).toEqual(['claude:c1'])
    expect(host.getSelection().claude).toBeNull()

    // Owner loss stops immediately and never starts next row.
    const q2 = host.makeQueue()
    const run2 = q2.start(rows.slice(1, 3))
    await flush()
    host.flows.get('c2')!.reject(new Error('Sign-in ownership lost'))
    await run2
    expect(q2.getSnapshot().status).toBe('stopped')
    expect(q2.getSnapshot().stopReason).toBe('ownerLost')
    expect(host.started).toEqual(['claude:c1', 'claude:c2'])

    // Restart: fresh controller starts idle with no deferred selection; explicit start skips already-done c1.
    const q3 = host.makeQueue()
    expect(q3.getSnapshot().status).toBe('idle')
    const run3 = q3.start([rows[0], rows[1]])
    await flush()
    expect(q3.getSnapshot().current?.accountId).toBe('c2')
    host.flows.get('c2')!.resolve()
    await run3
    expect(q3.getSnapshot().status).toBe('completed')
    expect(host.getSelection().claude).toBeNull()
  })

  it('handles hostChanged, unconfirmedCancel (false & throw) blocking concurrent start, and skip after cancel', async () => {
    const host = createFakeHost()
    const q = host.makeQueue()
    // skip() after cancel() must not downgrade cancel to skip.
    const r1 = q.start(rows.slice(0, 2))
    await flush()
    await q.cancel()
    await q.skip()
    host.flows.get('c1')!.reject(new Error('cancelled'))
    await r1
    expect(q.getSnapshot().stopReason).toBe('cancelled')

    // unconfirmedCancel (cancel returns false): stops immediately and blocks competing start until unsettled signIn settles.
    host.setCancelResult(false)
    const r2 = q.start(rows.slice(0, 2))
    await flush()
    await q.skip()
    expect(q.getSnapshot().status).toBe('stopped')
    expect(q.getSnapshot().stopReason).toBe('unconfirmedCancel')
    await expect(q.start(rows.slice(0, 1))).rejects.toThrow(/already running/)
    host.flows.get('c1')!.reject(new Error('late error'))
    await r2
    expect(q.getSnapshot().stopReason).toBe('unconfirmedCancel')

    // hostChanged mid-run stops before next step and clears deferred selection.
    host.setCancelResult(true)
    const r3 = q.start(rows.slice(0, 2), [
      { provider: 'claude', targetAccountId: 'c1', selectionRevision: 1 }
    ])
    await flush()
    host.setHostCheck({ ok: false, reason: 'hostChanged' })
    host.flows.get('c1')!.resolve()
    await r3
    expect(q.getSnapshot().status).toBe('stopped')
    expect(q.getSnapshot().stopReason).toBe('hostChanged')
    expect(host.getSelection().claude).toBeNull()
  })
})
