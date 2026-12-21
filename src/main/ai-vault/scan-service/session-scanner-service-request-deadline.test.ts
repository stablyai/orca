import { afterEach, describe, expect, it, vi } from 'vitest'
import { setActiveSink } from '../../observability/tracer'
import { AI_VAULT_SERVICE_MAX_CALLS } from './session-scanner-service-client-state'
import { AiVaultScannerServiceClient } from './session-scanner-service-client'
import {
  AI_VAULT_SERVICE_PROTOCOL_VERSION,
  type AiVaultServiceRequestBody
} from './session-scanner-service-protocol'
import { FakeChild, fakeProcess } from './session-scanner-service-fake-child.test-fixture'

const TIMEOUT = 'AI Vault service timed out after 15000ms.'

function startClient(
  children: FakeChild[],
  peer?: () => AiVaultScannerServiceClient | undefined,
  transient = false
): AiVaultScannerServiceClient {
  return new AiVaultScannerServiceClient({
    peer,
    transient,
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

it('shares one admission limit across isolated scanners and releases cancelled calls', async () => {
  vi.useFakeTimers()
  const children: FakeChild[] = []
  const history = startClient(children)
  const sidebar = startClient([], () => history, true)
  const pending = new AbortController()
  try {
    const queued = Array.from({ length: AI_VAULT_SERVICE_MAX_CALLS }, () =>
      history
        .request({ type: 'request', operation: 'scan', options: {} }, pending.signal)
        .catch((error: Error) => error.name)
    )
    async function expectFull(): Promise<void> {
      const overflow = new AbortController()
      const rejected = sidebar.request(TITLES, overflow.signal)
      overflow.abort()
      await expect(rejected).rejects.toThrow('queue is full')
    }
    await vi.advanceTimersByTimeAsync(0)
    await expectFull()
    const child = children[0]!
    child.emit('disconnect')
    // The sent scan still owns its slot while the worker's exit reason is unknown.
    await expectFull()
    child.stderr.emit('data', 'FATAL ERROR: Reached heap limit\n')
    child.emit('close')
    await expectFull()
    pending.abort()
    await expect(Promise.all(queued)).resolves.toEqual(
      Array(AI_VAULT_SERVICE_MAX_CALLS).fill('AbortError')
    )
    const admitted = new AbortController()
    const next = sidebar.request(TITLES, admitted.signal)
    admitted.abort()
    await expect(next).rejects.toMatchObject({ name: 'AbortError' })
  } finally {
    pending.abort()
    history.dispose()
    sidebar.dispose()
  }
})

function scannerPair() {
  const historyWorkers: FakeChild[] = []
  const sidebarWorkers: FakeChild[] = []
  const history = startClient(historyWorkers, (): AiVaultScannerServiceClient => sidebar)
  const sidebar = startClient(sidebarWorkers, () => history, true)
  return { history, sidebar, historyWorkers, sidebarWorkers }
}

const scan: AiVaultServiceRequestBody = { type: 'request', operation: 'scan', options: {} }

it('keeps History admission available when distinct sidebar scans flood the service', async () => {
  vi.useFakeTimers()
  const { history, sidebar, historyWorkers } = scannerPair()
  const stop = new AbortController()
  try {
    const attempts = Array.from({ length: AI_VAULT_SERVICE_MAX_CALLS }, () =>
      sidebar.request(scan, stop.signal).catch((error: Error) => error.message)
    )
    const command = history.request(TITLES, stop.signal).catch((error: Error) => error.message)
    await vi.advanceTimersByTimeAsync(0)
    expect(historyWorkers).toHaveLength(1)
    stop.abort()
    await expect(command).resolves.toContain('cancelled')
    expect(
      (await Promise.all(attempts)).filter(
        (message) => message === 'AI Vault service queue is full.'
      )
    ).toHaveLength(14)
  } finally {
    stop.abort()
    history.dispose()
    sidebar.dispose()
  }
})

it.each([false, true])(
  'lets History interrupt and then resume a sidebar scan (sent: %s)',
  async (sent) => {
    vi.useFakeTimers()
    const { history, sidebar, historyWorkers, sidebarWorkers } = scannerPair()
    try {
      const read = sidebar.request(scan).catch((error: Error) => error.message)
      if (sent) {
        await vi.advanceTimersByTimeAsync(0)
      }
      const list = history.request(scan).catch((error: Error) => error.message)
      await vi.advanceTimersByTimeAsync(0)
      const worker = sidebarWorkers[0]!
      const finish = (child: FakeChild, id: number, message: string) =>
        child.emit('message', { type: 'error', id, message, retryable: false })
      if (sent) {
        expect(worker.sent).toContainEqual({ type: 'cancel', id: 1 })
        expect(historyWorkers).toHaveLength(0)
        finish(worker, 1, 'interrupted')
        await vi.advanceTimersByTimeAsync(0)
      }
      expect(historyWorkers).toHaveLength(1)
      expect(worker.sent).not.toContainEqual(
        expect.objectContaining({ type: 'request', id: sent ? 2 : 1 })
      )
      finish(historyWorkers[0]!, 1, 'history finished')
      await expect(list).resolves.toBe('history finished')
      await vi.advanceTimersByTimeAsync(0)
      const id = sent ? 2 : 1
      expect(worker.sent).toContainEqual(expect.objectContaining({ type: 'request', id }))
      finish(worker, id, 'sidebar finished')
      await expect(read).resolves.toBe('sidebar finished')
    } finally {
      history.dispose()
      sidebar.dispose()
    }
  }
)

it('gives an interrupted sidebar scan one complete turn between queued History scans', async () => {
  vi.useFakeTimers()
  const { history, sidebar, historyWorkers, sidebarWorkers } = scannerPair()
  const outcome = (client: AiVaultScannerServiceClient) =>
    client.request(scan).catch((error: Error) => error.message)
  const finish = (child: FakeChild, id: number, message: string) =>
    child.emit('message', { type: 'error', id, message, retryable: false })
  try {
    const read = outcome(sidebar)
    await vi.advanceTimersByTimeAsync(0)
    const first = outcome(history)
    const second = outcome(history)
    const worker = sidebarWorkers[0]!
    finish(worker, 1, 'interrupted')
    await vi.advanceTimersByTimeAsync(0)
    const normal = historyWorkers[0]!
    finish(normal, 1, 'first')
    await expect(first).resolves.toBe('first')
    await vi.advanceTimersByTimeAsync(0)
    expect(worker.sent).toContainEqual(expect.objectContaining({ type: 'request', id: 2 }))
    const third = outcome(history)
    await vi.advanceTimersByTimeAsync(0)
    expect(worker.sent).not.toContainEqual({ type: 'cancel', id: 2 })
    expect(normal.sent).not.toContainEqual(expect.objectContaining({ type: 'request', id: 2 }))
    finish(worker, 2, 'imported')
    await expect(read).resolves.toBe('imported')
    await vi.advanceTimersByTimeAsync(0)
    finish(normal, 2, 'second')
    await vi.advanceTimersByTimeAsync(0)
    finish(normal, 3, 'third')
    await expect(Promise.all([second, third])).resolves.toEqual(['second', 'third'])
  } finally {
    history.dispose()
    sidebar.dispose()
  }
})

it('keeps the resumed scan protected when History withdraws before the cancellation ack', async () => {
  vi.useFakeTimers()
  const { history, sidebar, historyWorkers, sidebarWorkers } = scannerPair()
  const stop = new AbortController()
  try {
    const read = sidebar.request(scan).catch((error: Error) => error.message)
    await vi.advanceTimersByTimeAsync(0)
    const first = history.request(scan, stop.signal).catch((error: Error) => error.name)
    const worker = sidebarWorkers[0]!
    stop.abort()
    await expect(first).resolves.toBe('AbortError')
    worker.emit('message', { type: 'error', id: 1, message: 'interrupted', retryable: false })
    await vi.advanceTimersByTimeAsync(0)
    expect(worker.sent).toContainEqual(expect.objectContaining({ type: 'request', id: 2 }))
    const second = history.request(scan).catch((error: Error) => error.message)
    await vi.advanceTimersByTimeAsync(0)
    expect(worker.sent).not.toContainEqual({ type: 'cancel', id: 2 })
    worker.emit('message', { type: 'error', id: 2, message: 'imported', retryable: false })
    await expect(read).resolves.toBe('imported')
    await vi.advanceTimersByTimeAsync(0)
    historyWorkers[0]!.emit('message', { type: 'error', id: 2, message: 'next', retryable: false })
    await expect(second).resolves.toBe('next')
  } finally {
    history.dispose()
    sidebar.dispose()
  }
})

it.each(['timeout', 'oom'])('resumes interrupted sidebar work after worker %s', async (reason) => {
  vi.useFakeTimers()
  const { history, sidebar, historyWorkers, sidebarWorkers } = scannerPair()
  try {
    const read = sidebar.request(scan).catch((error: Error) => error.message)
    await vi.advanceTimersByTimeAsync(0)
    const list = history.request(scan).catch((error: Error) => error.message)
    const worker = sidebarWorkers[0]!
    if (reason === 'oom') {
      worker.emit('disconnect')
      worker.stderr.emit('data', 'FATAL ERROR: Reached heap limit\n')
    } else {
      await vi.advanceTimersByTimeAsync(2000)
      expect(worker.sent).toContainEqual({ type: 'shutdown' })
    }
    expect(historyWorkers).toHaveLength(0)
    worker.emit('close')
    await vi.advanceTimersByTimeAsync(300)
    expect(sidebarWorkers).toHaveLength(1)
    historyWorkers[0]!.emit('message', { type: 'error', id: 1, message: 'done', retryable: false })
    await expect(list).resolves.toBe('done')
    await vi.advanceTimersByTimeAsync(2500)
    expect(sidebarWorkers).toHaveLength(2)
    const retry = sidebarWorkers[1]!
    expect(retry.sent).not.toContainEqual({ type: 'shutdown' })
    expect(retry.sent).toContainEqual(expect.objectContaining({ type: 'request', id: 2 }))
    retry.emit('message', { type: 'error', id: 2, message: 'resumed', retryable: false })
    await expect(read).resolves.toBe('resumed')
  } finally {
    history.dispose()
    sidebar.dispose()
  }
})

it('waits for a sidebar cancellation ack, then runs History before a replacement scan', async () => {
  vi.useFakeTimers()
  const { history, sidebar, historyWorkers, sidebarWorkers } = scannerPair()
  const stop = new AbortController()
  const first = sidebar.request(scan, stop.signal).catch((error: Error) => error.name)
  try {
    await vi.advanceTimersByTimeAsync(0)
    stop.abort()
    await expect(first).resolves.toBe('AbortError')
    const next = sidebar.request(scan).catch((error: Error) => error.message)
    const normal = history.request(scan).catch((error: Error) => error.message)
    await vi.advanceTimersByTimeAsync(0)
    expect(historyWorkers).toHaveLength(0)
    const fail = (child: FakeChild, id: number, message: string) =>
      child.emit('message', { type: 'error', id, message, retryable: false })
    fail(sidebarWorkers[0]!, 1, 'cancelled')
    await vi.advanceTimersByTimeAsync(0)
    expect(historyWorkers).toHaveLength(1)
    expect(sidebarWorkers[0]!.sent).not.toContainEqual(
      expect.objectContaining({ type: 'request', id: 2 })
    )
    fail(historyWorkers[0]!, 1, 'history done')
    await expect(normal).resolves.toBe('history done')
    await vi.advanceTimersByTimeAsync(0)
    expect(sidebarWorkers[0]!.sent).toContainEqual(
      expect.objectContaining({ type: 'request', id: 2 })
    )
    fail(sidebarWorkers[0]!, 2, 'sidebar done')
    await expect(next).resolves.toBe('sidebar done')
  } finally {
    history.dispose()
    sidebar.dispose()
  }
})

it('does not start a sidebar scan while a retiring History child is still scanning', async () => {
  vi.useFakeTimers()
  const { history, sidebar, historyWorkers, sidebarWorkers } = scannerPair()
  try {
    const work = history.request(scan).catch((error: Error) => error.message)
    const prompt = history.request(FIRST_PROMPT).catch((error: Error) => error.message)
    const waiting = sidebar.request(scan).catch((error: Error) => error.message)
    await vi.advanceTimersByTimeAsync(15_500)
    await expect(prompt).resolves.toBe(TIMEOUT)
    await expect(work).resolves.toBe(TIMEOUT)
    expect(historyWorkers[0]!.sent).toContainEqual({ type: 'shutdown' })
    expect(sidebarWorkers).toHaveLength(0)
    historyWorkers[0]!.emit('close')
    await vi.advanceTimersByTimeAsync(0)
    expect(sidebarWorkers).toHaveLength(1)
    sidebarWorkers[0]!.emit('message', {
      type: 'error',
      id: 1,
      message: 'completed after close',
      retryable: false
    })
    await expect(waiting).resolves.toBe('completed after close')
  } finally {
    history.dispose()
    sidebar.dispose()
  }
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
})
