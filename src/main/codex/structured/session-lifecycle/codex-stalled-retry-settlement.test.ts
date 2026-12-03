import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readAgentJournalTurn } from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { openStopJournal } from '../../../native-chat/agent-session-journal/journal-stop-writer.test-fixture'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import { readRecord } from '../../app-server/codex-item-field-readers'
import { CodexSharedLeaseQueue } from '../../app-server/shared-servers/codex-shared-lease-queue'
import { retiringHungCodexServers } from '../../app-server/shared-servers/codex-shared-server-hang-watch'
import { CodexAppServerTimeoutError } from '../../app-server/codex-app-server-session'
import { codexAcquisitionNotificationHandler } from '../acquisition/codex-structured-acquisition-notification'
import { CodexAcquisitionWindow } from '../acquisition/codex-structured-acquisition-window'
import { CodexBackgroundTaskTracker } from '../background-work/codex-background-task-tracker'
import { CodexSubagentExecutions } from '../background-work/codex-subagent-executions'
import { createCodexJournalTranslator } from '../journal/codex-structured-journal-translation'
import { withCodexRetryStop } from '../turns/codex-provider-retry-budget'
import { createCodexDispatchEchoes } from '../turns/codex-structured-dispatch-echo'
import {
  createCodexStructuredNotificationRetry,
  type CodexStructuredNotificationRetry
} from './codex-structured-notification-retry'
import { codexSessionLifecycle, type CodexSession } from './codex-structured-session-state'
import { createCodexRetryBudgetTranslator } from './codex-stalled-retry-settlement'

const CHAT = 'chat'
const THREAD = 'thread'
const TURN = 'turn'
const TEN_MINUTES = 600_000
const cleanups: (() => void)[] = []

function harness() {
  const journal = openStopJournal()
  const translator = createCodexJournalTranslator({
    sink: journal.sink,
    primaryThreadId: () => THREAD,
    sessionId: CHAT
  })
  const request = vi.fn(async () => ({}))
  const sessions = new Map<string, CodexSession>()
  const deps = {
    resolveLaunch: async () => {
      throw new Error('fixture uses the active transport')
    }
  }
  const notifications: CodexStructuredNotificationRetry = createCodexStructuredNotificationRetry({
    sessionFor: (id) => sessions.get(id),
    translate: createCodexRetryBudgetTranslator(
      sessions,
      deps,
      () => notifications,
      (_, event) => translator.handle(event)
    )
  })
  let seq = 0
  let generation = 0
  const attach = (reattached = false) => {
    sessions.get(CHAT)?.retryBudget?.dispose()
    const acquisition = new CodexAcquisitionWindow()
    const lifecycle = codexSessionLifecycle(1, `attach-${++generation}`)
    const transport: CodexAppServerConnection = {
      request,
      pid: undefined,
      closed: false,
      notify: () => {},
      respond: () => {},
      respondWithError: () => {},
      close: async () => true,
      ...(reattached
        ? {
            relay: {
              reattached: true,
              ownServer: true,
              releaseOutput: () => {},
              recordSeq: () => seq,
              replayThrough: () => 10,
              endedWork: () => undefined,
              openWork: () => undefined
            }
          }
        : {})
    }
    acquisition.connection = transport
    const dispatchEchoes = createCodexDispatchEchoes()
    sessions.set(CHAT, {
      ...lifecycle,
      connection: transport,
      threadId: THREAD,
      activeTurnIds: new Set(reattached ? [TURN] : []),
      abortedTurnIds: new Set(),
      options: new Map(),
      reportedOptions: {},
      prompts: acquisition.prompts,
      backgroundTasks: new CodexBackgroundTaskTracker(THREAD, new CodexSubagentExecutions()),
      dispatchEchoes,
      translator
    })
    const receive = codexAcquisitionNotificationHandler({
      acquisition,
      live: { generation: lifecycle.acquisitionGeneration, session: () => sessions.get(CHAT) },
      sessionId: CHAT,
      dispatchEchoes,
      primaryThreadId: () => THREAD,
      notificationRetries: notifications,
      deliver: (_window, _id, event) => event(),
      now: Date.now
    })
    acquisition.drain()
    return (method: string, params: Record<string, unknown> = {}, replayed?: true) =>
      receive(method, { threadId: THREAD, turnId: TURN, ...params }, replayed)
  }
  let frame = attach()
  frame('turn/started', { turn: { id: TURN } })
  cleanups.push(() => {
    sessions.get(CHAT)?.retryBudget?.dispose()
    notifications.clear(CHAT, null)
    translator.dispose()
    journal.close()
  })
  return {
    request,
    frame: (...args: Parameters<typeof frame>) => frame(...args),
    attach: () => {
      frame = attach(true)
    },
    setSeq: (value: number) => {
      seq = value
    },
    stop: () => {
      const release = Promise.withResolvers<void>()
      const result = withCodexRetryStop(
        sessions,
        { sessionId: CHAT, fence: 1 },
        () => release.promise
      )
      return async () => {
        release.resolve()
        await result
      }
    },
    retry: (message: string, status = 503, replayed?: true) =>
      frame(
        'error',
        {
          willRetry: true,
          error: {
            message: 'Reconnecting',
            additionalDetails: message,
            codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: status } }
          }
        },
        replayed
      ),
    outcomes: () =>
      journal.items().flatMap(({ body }) => readAgentJournalTurn(body)?.outcome ?? []),
    failures: () =>
      journal
        .items()
        .flatMap(({ body }) =>
          body.kind === 'status' && body.failure?.kind !== 'providerRetrying' && body.failure
            ? [body.failure]
            : []
        )
  }
}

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
