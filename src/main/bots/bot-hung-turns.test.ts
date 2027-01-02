import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { ChatModelWaitJournal } from '../runtime/orchestration/workers/turn-stops/chat-model-wait-journal'
import { createBotHungTurns } from './bot-hung-turns'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

const SESSION = 'bot-chat'
const turn: AgentJournalRenderItem = {
  itemId: 'turn',
  revision: 1,
  sequence: 1,
  observedAt: 0,
  turnScope: { kind: 'thread' },
  body: { kind: 'turn', turnId: 't1', state: 'running', startedAt: 0 }
}

/** A bot chat whose turn goes silent, with the Stop in force made by `stopCaller`. */
function hungChat(stopCaller: string) {
  let emit: (items: AgentJournalRenderItem[]) => void = () => {}
  const journal: ChatModelWaitJournal = {
    observe: (_id, onItems, onSeed) => {
      emit = onItems
      queueMicrotask(() => {
        onItems([turn])
        onSeed('ready')
      })
      return () => {}
    }
  }
  const sleep: { until?: number } = {}
  const moveUnresponsive = vi.fn(async () => 'sent' as const)
  const cancel = vi.fn(async () => ({ ok: true }))
  const mayStopHungTurn = vi.fn(async () => true)
  const marks: (() => void)[] = []
  const expectMove = () => {
    const decided = vi.fn()
    marks.push(decided)
    return decided
  }
  const host = {
    mutations: { cancel },
    reads: { sleepingUntil: () => sleep.until },
    deps: { store: { requireWritableRecord: () => ({ lease: { runtimeFence: 1 } }) } },
    usageLimitContinue: {
      fallback: { hasNextAgent: () => true, mayStopHungTurn, moveUnresponsive, expectMove }
    },
    conversation: async () => ({
      journal: {
        queuedMessages: {
          userStopInForce: async () => ({ sequence: 2, event: { caller: stopCaller } })
        }
      }
    })
  }
  const hung = createBotHungTurns({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hung-turn stop reads only these host members.
    host: () => host as never,
    isBotChat: () => true,
    journal
  })
  return {
    hung,
    cancel,
    moveUnresponsive,
    mayStopHungTurn,
    marks,
    sleep,
    emit: () => emit([turn])
  }
}

it.each([
  ['the watchdog’s own Stop', 'bot-chat-stall', 1],
  ['a person’s Stop that landed first', 'desktop', 0]
] as const)(
  'after %s ends a hung turn, moves the chat %i time(s)',
  async (_name, caller, moves) => {
    const { hung, cancel, moveUnresponsive } = hungChat(caller)
    hung.statusChanged(SESSION, 'working')
    await vi.advanceTimersByTimeAsync(11 * 60_000)
    expect(cancel).toHaveBeenCalledTimes(1)
    hung.turnEnded(SESSION, 't1')
    await vi.advanceTimersByTimeAsync(0)
    expect(moveUnresponsive).toHaveBeenCalledTimes(moves)
    hung.dispose()
  }
)

it('retries a failed Stop of a still-silent turn after another stretch, three times at most', async () => {
  const { hung, cancel, marks, emit } = hungChat('bot-chat-stall')
  cancel.mockResolvedValue({ ok: false })
  hung.statusChanged(SESSION, 'working')
  await vi.advanceTimersByTimeAsync(11 * 60_000)
  expect(cancel).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(60 * 60_000)
  expect(cancel).toHaveBeenCalledTimes(3)
  // No run waits on a move whose Stop failed.
  expect(marks).toHaveLength(3)
  marks.forEach((decided) => expect(decided).toHaveBeenCalledTimes(1))
  // Activity of the same turn starts another silent stretch, not another three tries.
  emit()
  await vi.advanceTimersByTimeAsync(60 * 60_000)
  expect(cancel).toHaveBeenCalledTimes(3)
  hung.dispose()
})

it('never stops a turn in its planned sleep, and stops one still silent 10 minutes after it', async () => {
  const { hung, cancel, sleep } = hungChat('bot-chat-stall')
  hung.statusChanged(SESSION, 'working')
  sleep.until = Date.now() + 30 * 60_000
  await vi.advanceTimersByTimeAsync(39 * 60_000)
  expect(cancel).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(2 * 60_000)
  expect(cancel).toHaveBeenCalledTimes(1)
  hung.dispose()
})

it('does not stop a turn whose planned sleep starts as the stop is decided, but reports it later', async () => {
  const { hung, cancel, mayStopHungTurn, sleep } = hungChat('bot-chat-stall')
  mayStopHungTurn.mockImplementationOnce(async () => {
    sleep.until = Date.now() + 30 * 60_000
    return true
  })
  hung.statusChanged(SESSION, 'working')
  await vi.advanceTimersByTimeAsync(49 * 60_000)
  expect(cancel).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(2 * 60_000)
  expect(cancel).toHaveBeenCalledTimes(1)
  hung.dispose()
})

it('leaves no run waiting on a Stop that was taken but left its turn running', async () => {
  const { hung, cancel, marks, emit } = hungChat('desktop')
  hung.statusChanged(SESSION, 'working')
  await vi.advanceTimersByTimeAsync(11 * 60_000)
  expect(cancel).toHaveBeenCalledTimes(1)
  emit()
  await vi.advanceTimersByTimeAsync(11 * 60_000)
  expect(cancel).toHaveBeenCalledTimes(2)
  const [first, second] = marks
  expect(first).toHaveBeenCalledTimes(1)
  expect(second).not.toHaveBeenCalled()
  hung.turnEnded(SESSION, 't1')
  await vi.advanceTimersByTimeAsync(0)
  expect(second).toHaveBeenCalledTimes(1)
  hung.dispose()
})
