import { afterEach, describe, expect, it, vi } from 'vitest'
import { setActiveSink } from '../../observability/tracer'
import { AiVaultScannerServiceClient } from './session-scanner-service-client'
import {
  AI_VAULT_SERVICE_PROTOCOL_VERSION,
  type AiVaultServiceRequestBody
} from './session-scanner-service-protocol'
import { createChildSessionSearchService } from '../../ai-vault-search/session-search-child-service'
import { FakeChild, fakeProcess } from './session-scanner-service-fake-child.test-fixture'

const TIMEOUT = 'AI Vault service timed out after 15000ms.'

function startClient(children: FakeChild[]): AiVaultScannerServiceClient {
  return new AiVaultScannerServiceClient({
    processFactory: () => {
      const child = new FakeChild()
      children.push(child)
      // The client attaches its listeners synchronously after the factory returns.
      queueMicrotask(() =>
        child.emit('message', {
          type: 'ready',
          protocol: AI_VAULT_SERVICE_PROTOCOL_VERSION,
          pid: children.length
        })
      )
      return fakeProcess(child)
    },
    init: () => ({ sessionParseCache: null, sessionSearch: null })
  })
}

// Titles honor the child's abort signal, so the real child acknowledges a cancel; subagents and
// first-prompt reads do not.
const TITLES: AiVaultServiceRequestBody = {
  type: 'request',
  operation: 'titles',
  requests: [{ agent: 'claude', sessionId: 'session', transcriptPath: '/sessions/session.jsonl' }]
}

/** Sends a request through the newest child and returns its id plus how the call ended. */
async function sendSlowRequest(
  client: AiVaultScannerServiceClient,
  children: FakeChild[],
  request: AiVaultServiceRequestBody
): Promise<{ id: number; outcome: Promise<string> }> {
  const outcome = client.request(request).then(
    () => 'resolved',
    (error: Error) => error.message
  )
  // Lets the child report ready; the request deadline starts once the child has the request.
  await vi.advanceTimersByTimeAsync(0)
  const child = children.at(-1)!
  const sent = child.sent.findLast(
    (message): message is { type: 'request'; id: number } =>
      typeof message === 'object' &&
      message !== null &&
      'type' in message &&
      message.type === 'request'
  )
  if (!sent) {
    throw new Error('request was not sent')
  }
  return { id: sent.id, outcome }
}

afterEach(() => {
  setActiveSink(null)
  vi.useRealTimers()
})

describe('AiVaultScannerServiceClient request deadlines', () => {
  it('fails only the overdue request while the child acknowledges the cancel, so it never restarts', async () => {
    vi.useFakeTimers()
    const spans: unknown[] = []
    setActiveSink({ push: (record) => spans.push(record), flush() {}, close() {} })
    const children: FakeChild[] = []
    const client = startClient(children)
    try {
      // More overdue requests than the restart circuit's three faults per minute.
      for (let round = 0; round < 4; round++) {
        const { id, outcome } = await sendSlowRequest(client, children, TITLES)
        await vi.advanceTimersByTimeAsync(15_000)
        await expect(outcome).resolves.toBe(TIMEOUT)
        expect(children[0]!.sent).toContainEqual({ type: 'cancel', id })
        await vi.advanceTimersByTimeAsync(500)
        // A cancelled read either unwinds with an error or finishes first; both release the lane.
        children[0]!.emit(
          'message',
          round % 2 === 0
            ? { type: 'error', id, message: 'cancelled', retryable: true }
            : { type: 'result', id, operation: 'titles', value: { titles: [] } }
        )
      }
      expect(spans).toContainEqual(
        expect.objectContaining({
          name: 'aiVault.service.requestTimeout',
          attributes: { operation: 'titles' }
        })
      )
      expect(children).toHaveLength(1)
      expect(children[0]!.sent).not.toContainEqual({ type: 'shutdown' })
      expect(children[0]!.killed).toBe(false)

      const { id, outcome } = await sendSlowRequest(client, children, TITLES)
      children[0]!.emit('message', {
        type: 'result',
        id,
        operation: 'titles',
        value: { titles: [] }
      })
      await expect(outcome).resolves.toBe('resolved')
    } finally {
      client.dispose()
    }
  })

  it('retires a child that does not acknowledge the cancel and moves queued requests on', async () => {
    vi.useFakeTimers()
    const children: FakeChild[] = []
    const client = startClient(children)
    try {
      const hung = await sendSlowRequest(client, children, TITLES)
      void client.request(TITLES).catch(() => undefined)
      await vi.advanceTimersByTimeAsync(15_000)
      await expect(hung.outcome).resolves.toBe(TIMEOUT)
      expect(children[0]!.sent).toContainEqual({ type: 'cancel', id: hung.id })
      await vi.advanceTimersByTimeAsync(1_999)
      expect(children[0]!.sent).not.toContainEqual({ type: 'shutdown' })
      await vi.advanceTimersByTimeAsync(1)
      expect(children[0]!.sent).toContainEqual({ type: 'shutdown' })

      // The queued call is sent to the replacement child rather than waiting on the hung one.
      await vi.advanceTimersByTimeAsync(1_000)
      expect(children).toHaveLength(2)
      expect(children[1]!.sent).toContainEqual(
        expect.objectContaining({ type: 'request', operation: 'titles' })
      )
    } finally {
      client.dispose()
    }
  })

  it('dispatches searchSessions concurrently while searchReconcile runs on the reconcile lane', async () => {
    vi.useFakeTimers()
    const children: FakeChild[] = []
    const client = startClient(children)
    try {
      const reconcile = client.request({ type: 'request', operation: 'searchReconcile' })
      const search = client.request({
        type: 'request',
        operation: 'searchSessions',
        request: { query: 'needle' }
      })
      await vi.advanceTimersByTimeAsync(0)
      expect(children[0]!.sent).toContainEqual({
        type: 'request',
        id: 1,
        operation: 'searchReconcile'
      })
      expect(children[0]!.sent).toContainEqual({
        type: 'request',
        id: 2,
        operation: 'searchSessions',
        request: { query: 'needle' }
      })

      children[0]!.emit('message', {
        type: 'result',
        id: 2,
        operation: 'searchSessions',
        value: {
          kind: 'results',
          hits: [],
          page: { cursor: null, hasMore: false },
          generation: 1,
          truncated: { candidates: false, snippets: 0, query: false, freshness: false },
          durationMs: 1
        }
      })
      await expect(search).resolves.toMatchObject({ kind: 'results', hits: [] })
      children[0]!.emit('message', {
        type: 'result',
        id: 1,
        operation: 'searchReconcile',
        value: null
      })
      await expect(reconcile).resolves.toBeNull()
    } finally {
      client.dispose()
    }
  })

  it('shares one in-flight reconcile promise across concurrent child search service callers', async () => {
    let calls = 0
    let deferred = Promise.withResolvers<void>()
    const service = createChildSessionSearchService({
      search: async () => ({ kind: 'unavailable', reason: 'not-ready' }),
      status: async () => {
        throw new Error('unused')
      },
      reconcile: () => {
        calls += 1
        return deferred.promise
      }
    })
    const first = service.reconcile()
    const second = service.reconcile()
    expect(calls).toBe(1)
    expect(second).toBe(first)

    deferred.reject(new Error('reconcile failed'))
    await expect(first).rejects.toThrow('reconcile failed')
    await expect(second).rejects.toThrow('reconcile failed')

    deferred = Promise.withResolvers<void>()
    const third = service.reconcile()
    expect(calls).toBe(2)
    deferred.resolve()
    await expect(third).resolves.toBeUndefined()
  })
})
