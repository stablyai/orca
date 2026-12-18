import { afterEach, describe, expect, it, vi } from 'vitest'
import { setActiveSink } from '../../observability/tracer'
import { AiVaultScannerServiceClient } from './session-scanner-service-client'
import {
  AI_VAULT_SERVICE_PROTOCOL_VERSION,
  type AiVaultServiceRequestBody
} from './session-scanner-service-protocol'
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
const SUBAGENTS: AiVaultServiceRequestBody = {
  type: 'request',
  operation: 'subagents',
  request: { agent: 'claude', parentFilePath: '/sessions/parent.jsonl' }
}
const FIRST_PROMPT: AiVaultServiceRequestBody = {
  type: 'request',
  operation: 'firstPrompt',
  request: { agent: 'claude', filePath: '/sessions/session.jsonl' }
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

  it.each([
    ['subagents', SUBAGENTS],
    ['firstPrompt', FIRST_PROMPT]
  ])(
    'retires the child at the deadline for %s, which the child cannot cancel',
    async (_operation, request) => {
      vi.useFakeTimers()
      const children: FakeChild[] = []
      const client = startClient(children)
      try {
        const hung = await sendSlowRequest(client, children, request)
        void client.request({ type: 'request', operation: 'searchStatus' }).catch(() => undefined)
        await vi.advanceTimersByTimeAsync(15_000)
        await expect(hung.outcome).resolves.toBe(TIMEOUT)
        // No cancel grace: an acknowledgement could only arrive once the read had finished anyway.
        expect(children[0]!.sent).not.toContainEqual({ type: 'cancel', id: hung.id })
        expect(children[0]!.sent).toContainEqual({ type: 'shutdown' })

        await vi.advanceTimersByTimeAsync(1_000)
        expect(children).toHaveLength(2)
        expect(children[1]!.sent).toContainEqual(
          expect.objectContaining({ type: 'request', operation: 'searchStatus' })
        )
      } finally {
        client.dispose()
      }
    }
  )

  it('isolates conversationRead on its own lane and caps its queue without starving interactive reads', async () => {
    vi.useFakeTimers()
    const children: FakeChild[] = []
    const client = startClient(children)
    const CONVERSATION_READ: AiVaultServiceRequestBody = {
      type: 'request',
      operation: 'conversationRead',
      request: {
        id: '12345678-1234-4234-8234-123456789abc',
        source: {
          kind: 'transcript',
          agent: 'cursor',
          sessionId: 'session',
          filePath: '/sessions/session.jsonl'
        },
        request: {
          reference: 'orca-conversation://reference/12345678-1234-4234-8234-123456789abc?host=local'
        }
      }
    }
    try {
      const slowRead = await sendSlowRequest(client, children, CONVERSATION_READ)
      // An interactive request is dispatched immediately while conversationRead is still in flight.
      const promptPromise = client.request<{ prompt: string | null }>(FIRST_PROMPT)
      await vi.advanceTimersByTimeAsync(0)
      const promptSent = children[0]!.sent.find(
        (message): message is { type: 'request'; id: number; operation: string } =>
          typeof message === 'object' &&
          message !== null &&
          'type' in message &&
          message.type === 'request' &&
          'operation' in message &&
          message.operation === 'firstPrompt'
      )
      expect(promptSent).toBeDefined()
      children[0]!.emit('message', {
        type: 'result',
        id: promptSent!.id,
        operation: 'firstPrompt',
        value: { prompt: 'hello' }
      })
      await expect(promptPromise).resolves.toEqual({ prompt: 'hello' })

      // Filling the conversationRead reservation (4 total) rejects a 5th conversationRead
      // while leaving shared admission open for unrelated operations.
      const queuedReads = [
        client.request(CONVERSATION_READ).catch(() => 'settled'),
        client.request(CONVERSATION_READ).catch(() => 'settled'),
        client.request(CONVERSATION_READ).catch(() => 'settled')
      ]
      await expect(client.request(CONVERSATION_READ)).rejects.toThrow(
        'Too many conversation reference reads'
      )
      const secondPrompt = client.request<{ prompt: string | null }>(FIRST_PROMPT)
      await vi.advanceTimersByTimeAsync(0)
      const secondPromptSent = children[0]!.sent.findLast(
        (message): message is { type: 'request'; id: number; operation: string } =>
          typeof message === 'object' &&
          message !== null &&
          'type' in message &&
          message.type === 'request' &&
          'operation' in message &&
          message.operation === 'firstPrompt'
      )
      children[0]!.emit('message', {
        type: 'result',
        id: secondPromptSent!.id,
        operation: 'firstPrompt',
        value: { prompt: 'still-admitted' }
      })
      await expect(secondPrompt).resolves.toEqual({ prompt: 'still-admitted' })

      client.dispose()
      await slowRead.outcome
      await Promise.all(queuedReads)
    } finally {
      client.dispose()
    }
  })

  it('keeps conversationRead admission separate from the 16-slot general pool', async () => {
    vi.useFakeTimers()
    const children: FakeChild[] = []
    const client = startClient(children)
    const CONVERSATION_READ: AiVaultServiceRequestBody = {
      type: 'request',
      operation: 'conversationRead',
      request: {
        id: '12345678-1234-4234-8234-123456789abd',
        source: {
          kind: 'transcript',
          agent: 'claude',
          sessionId: 'session',
          filePath: '/sessions/session.jsonl'
        },
        request: {
          reference: 'orca-conversation://reference/12345678-1234-4234-8234-123456789abd?host=local'
        }
      }
    }
    try {
      const pending: Promise<unknown>[] = []
      for (let i = 0; i < 12; i++) {
        pending.push(client.request(FIRST_PROMPT).catch(() => 'settled'))
      }
      for (let i = 0; i < 4; i++) {
        pending.push(client.request(CONVERSATION_READ).catch(() => 'settled'))
      }
      await vi.advanceTimersByTimeAsync(0)
      await expect(client.request(CONVERSATION_READ)).rejects.toThrow(
        'Too many conversation reference reads'
      )
      // 4 conversationRead slots must not eat into the 16-slot general pool.
      for (let i = 0; i < 4; i++) {
        pending.push(client.request(FIRST_PROMPT).catch(() => 'settled'))
      }
      await expect(client.request(FIRST_PROMPT)).rejects.toThrow('AI Vault service queue is full.')
      client.dispose()
      await Promise.all(pending)
    } finally {
      client.dispose()
    }
  })

  it('cancels an in-flight conversationRead without retiring the shared child or failing unrelated work', async () => {
    vi.useFakeTimers()
    const children: FakeChild[] = []
    const client = startClient(children)
    const CONVERSATION_READ: AiVaultServiceRequestBody = {
      type: 'request',
      operation: 'conversationRead',
      request: {
        id: '12345678-1234-4234-8234-123456789abe',
        source: {
          kind: 'transcript',
          agent: 'claude',
          sessionId: 'session',
          filePath: '/sessions/session.jsonl'
        },
        request: {
          reference: 'orca-conversation://reference/12345678-1234-4234-8234-123456789abe?host=local'
        }
      }
    }
    try {
      const controller = new AbortController()
      const readOutcome = client.request(CONVERSATION_READ, controller.signal).then(
        () => 'resolved',
        (error: Error) => error.message
      )
      const titlesPromise = client.request<{ titles: unknown[] }>(TITLES)
      await vi.advanceTimersByTimeAsync(0)

      const readSent = children[0]!.sent.find(
        (message): message is { type: 'request'; id: number; operation: string } =>
          typeof message === 'object' &&
          message !== null &&
          'type' in message &&
          message.type === 'request' &&
          'operation' in message &&
          message.operation === 'conversationRead'
      )
      const titlesSent = children[0]!.sent.find(
        (message): message is { type: 'request'; id: number; operation: string } =>
          typeof message === 'object' &&
          message !== null &&
          'type' in message &&
          message.type === 'request' &&
          'operation' in message &&
          message.operation === 'titles'
      )
      expect(readSent).toBeDefined()
      expect(titlesSent).toBeDefined()

      controller.abort()
      await expect(readOutcome).resolves.toMatch(/cancel/i)
      expect(children[0]!.sent).toContainEqual({ type: 'cancel', id: readSent!.id })

      // Child acknowledges cancellation within the 2s grace window.
      await vi.advanceTimersByTimeAsync(100)
      children[0]!.emit('message', {
        type: 'error',
        id: readSent!.id,
        message: 'AI Vault scan cancelled.',
        retryable: true
      })
      await vi.advanceTimersByTimeAsync(2_000)

      expect(children).toHaveLength(1)
      expect(children[0]!.sent).not.toContainEqual({ type: 'shutdown' })
      expect(children[0]!.killed).toBe(false)

      children[0]!.emit('message', {
        type: 'result',
        id: titlesSent!.id,
        operation: 'titles',
        value: { titles: [] }
      })
      await expect(titlesPromise).resolves.toEqual({ titles: [] })
    } finally {
      client.dispose()
    }
  })
})
