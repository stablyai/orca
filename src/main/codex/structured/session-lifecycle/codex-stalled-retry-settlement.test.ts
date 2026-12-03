import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readRecord } from '../../app-server/codex-item-field-readers'
import { CodexSharedLeaseQueue } from '../../app-server/shared-servers/codex-shared-lease-queue'
import { retiringHungCodexServers } from '../../app-server/shared-servers/codex-shared-server-hang-watch'
import { CodexAppServerTimeoutError } from '../../app-server/codex-app-server-session'
import {
  cleanups,
  harness,
  TEN_MINUTES,
  THREAD,
  TURN
} from './codex-stalled-retry-settlement.test-fixture'

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
  vi.useRealTimers()
})

it('fails at the first live retry deadline with the last provider error and interrupts once', async () => {
  const chat = harness()
  chat.retry('Disconnected')
  await vi.advanceTimersByTimeAsync(TEN_MINUTES - 1)
  chat.frame('item/started', { item: { id: 'steer', type: 'userMessage', content: [] } })
  chat.retry('Provider returned 429', 429)
  expect(chat.outcomes()).toEqual([])
  await vi.advanceTimersByTimeAsync(1)
  chat.frame('turn/completed', { turn: { id: TURN, status: 'interrupted' } })
  await vi.advanceTimersByTimeAsync(TEN_MINUTES)
  expect(chat.outcomes()).toEqual(['failure'])
  expect(chat.failures()).toMatchObject([
    { kind: 'usageLimitReached', detail: { text: 'Provider returned 429' } }
  ])
  expect(chat.request.mock.calls).toEqual([
    [
      'turn/interrupt',
      { threadId: THREAD, turnId: TURN },
      { timeoutMs: 10_000, retireOnHang: false }
    ]
  ])
})

it('drops the deadline when the model recovers and preserves a quiet tool run', async () => {
  const chat = harness()
  chat.retry('Disconnected')
  await vi.advanceTimersByTimeAsync(TEN_MINUTES - 1)
  chat.frame('item/agentMessage/delta', { itemId: 'answer', delta: 'Recovered' })
  chat.frame('item/started', {
    item: { id: 'command', type: 'commandExecution', command: 'sleep', status: 'inProgress' }
  })
  await vi.advanceTimersByTimeAsync(TEN_MINUTES + 1)
  expect(chat.failures()).toEqual([])
  expect(chat.request).not.toHaveBeenCalled()
})

it.each([true, false])(
  'leaves the turn to a user Stop already in flight (retrying: %s)',
  async (retrying) => {
    const chat = harness()
    if (retrying) {
      chat.retry('Disconnected')
      await vi.advanceTimersByTimeAsync(TEN_MINUTES - 1)
    }
    const stopped = chat.stop()
    chat.retry('Disconnected while stopping')
    await vi.advanceTimersByTimeAsync(TEN_MINUTES)
    chat.frame('turn/completed', { turn: { id: TURN, status: 'interrupted' } })
    await stopped()
    expect(chat.outcomes()).toEqual(['cancellation'])
    expect(chat.request).not.toHaveBeenCalled()
  }
)

it('drops the previous watch on reattach and requires a new live retry', async () => {
  const chat = harness()
  chat.retry('Before reattach')
  await vi.advanceTimersByTimeAsync(TEN_MINUTES - 1)
  chat.attach()
  chat.setSeq(10)
  chat.retry('Recorded before the attach')
  chat.setSeq(11)
  chat.retry('Delivered from another lease', 503, true)
  await vi.advanceTimersByTimeAsync(TEN_MINUTES + 1)
  expect(chat.outcomes()).toEqual([])
  expect(chat.request).not.toHaveBeenCalled()
  chat.retry('Produced after reattach')
  await vi.advanceTimersByTimeAsync(TEN_MINUTES)
  expect(chat.outcomes()).toEqual(['failure'])
  expect(chat.request).toHaveBeenCalledOnce()
})

it('waits for shared notifications buffered across multiple drain batches', async () => {
  const chat = harness()
  const queue = new CodexSharedLeaseQueue({
    canDispatch: () => true,
    dispatch: (frame) => {
      if (frame.kind === 'notification') {
        chat.frame(frame.method, readRecord(frame.params))
      }
    },
    backlog: () => {},
    refuse: () => {}
  })
  chat.retry('Disconnected')
  await vi.advanceTimersByTimeAsync(TEN_MINUTES - 1)
  queue.push({
    kind: 'notification',
    method: 'item/commandExecution/outputDelta',
    params: { itemId: 'tool', delta: ' '.repeat(70_000) }
  })
  queue.push({
    kind: 'notification',
    method: 'item/agentMessage/delta',
    params: { itemId: 'answer', delta: 'Recovered' }
  })
  const settled = vi.fn()
  const drained = queue.afterBuffered()?.then(settled)
  queue.drain()
  expect(queue.pending).toBe(1)
  await Promise.resolve()
  expect(settled).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(0)
  await drained
  expect(settled).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(1)
  expect(chat.outcomes()).toEqual([])
  expect(chat.request).not.toHaveBeenCalled()
})

it('does not retire a shared server when the stalled retry interrupt times out', async () => {
  const close = vi.fn(async () => true)
  const connect = retiringHungCodexServers(async () => ({
    pid: undefined,
    closed: false,
    request: async () => {
      throw new CodexAppServerTimeoutError('Fixture interrupt timed out')
    },
    notify: () => {},
    respond: () => {},
    respondWithError: () => {},
    close
  }))
  const server = await connect({ command: 'fixture-codex', args: [], cwd: '.' })
  await expect(
    server.request(
      'turn/interrupt',
      { threadId: THREAD, turnId: TURN },
      {
        timeoutMs: 10_000,
        retireOnHang: false
      }
    )
  ).rejects.toThrow(CodexAppServerTimeoutError)
  await vi.advanceTimersByTimeAsync(120_000)
  expect(close).not.toHaveBeenCalled()
})

it('can start a new turn after the stalled retry interrupt times out', async () => {
  const chat = harness()
  chat.request.mockRejectedValueOnce(new CodexAppServerTimeoutError('Interrupt timed out'))
  chat.request.mockResolvedValueOnce({ turn: { id: 'fresh-turn' } })
  chat.retry('Disconnected')
  await vi.advanceTimersByTimeAsync(TEN_MINUTES)
  expect(chat.outcomes()).toEqual(['failure'])
  await expect(chat.send()).resolves.toMatchObject({ state: 'admitted' })
  expect(chat.request.mock.calls.map(([method]) => method)).toEqual([
    'turn/interrupt',
    'turn/start'
  ])
})

it('refuses a turn start that names the already-failed turn', async () => {
  const chat = harness()
  chat.request.mockRejectedValueOnce(new CodexAppServerTimeoutError('Interrupt timed out'))
  chat.request.mockResolvedValueOnce({ turn: { id: TURN } })
  chat.retry('Disconnected')
  await vi.advanceTimersByTimeAsync(TEN_MINUTES)
  await expect(chat.send()).resolves.toMatchObject({ state: 'rejected' })
  expect(chat.request.mock.calls.map(([method]) => method)).toEqual([
    'turn/interrupt',
    'turn/start'
  ])
})

it('keeps a late completion of a failed retry out of composer predictions', async () => {
  const chat = harness()
  chat.wantSuggestions()
  chat.retry('Disconnected')
  await vi.advanceTimersByTimeAsync(TEN_MINUTES)
  chat.frame('turn/completed', { turn: { id: TURN, status: 'completed' } })
  expect(chat.outcomes()).toEqual(['failure'])
  expect(chat.request.mock.calls.map(([method]) => method)).toEqual(['turn/interrupt'])
})
