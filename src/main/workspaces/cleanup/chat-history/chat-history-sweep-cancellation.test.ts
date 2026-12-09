import { expect, it, vi } from 'vitest'
import { partialRuntimeStore } from '../../../runtime/construction/test-context/runtime-store-partial-fixture'
import { ChatHistorySweepSchedule } from './chat-history-sweep-schedule'
import {
  deleteChatHistoryOfDeletedWorkspaces,
  type ChatHistorySweepParts
} from './deleted-workspace-chat-history'

vi.mock(import('./deleted-workspace-chat-history'), () => ({
  deleteChatHistoryOfDeletedWorkspaces: vi.fn()
}))

it('retries newly copied chats once a cancelled sweep finishes draining', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const abort = new AbortController()
  let onCopied: ((id: string) => void) | undefined
  const settings = partialRuntimeStore({
    getSettings: () => ({ deleteOrcaChatsWithWorkspace: true })
  })
  const schedule = new ChatHistorySweepSchedule(settings, abort.signal, (listener) => {
    onCopied = listener
    return () => {
      onCopied = undefined
    }
  })
  const empty = { deleted: 0, failed: 0, freedBytes: 0 }
  const unfinished = Promise.withResolvers<ChatHistorySweepParts>()
  const retried = Promise.withResolvers<ReadonlySet<string> | undefined>()
  vi.mocked(deleteChatHistoryOfDeletedWorkspaces)
    .mockResolvedValueOnce({ transcripts: empty, orcaChats: { ...empty, skipped: ['chat'] } })
    .mockReturnValueOnce(unfinished.promise)
    .mockImplementationOnce(async (_store, _signal, ids) => {
      retried.resolve(ids)
      return { transcripts: empty, orcaChats: { ...empty, deleted: 1 } }
    })
  try {
    await schedule.sweepIfDue('startup', 1)
    const timedOut = schedule.sweepIfDue('run-now', 2)
    onCopied?.('copied-during-sweep')
    await vi.advanceTimersByTimeAsync(15 * 60_000)
    expect(await timedOut).toEqual({ error: 'Chat history sweep timed out after 15 minutes.' })

    onCopied?.('chat')
    await vi.advanceTimersByTimeAsync(30_000)
    unfinished.resolve({ transcripts: empty, orcaChats: empty })
    await vi.advanceTimersByTimeAsync(30_000)
    const missed = Symbol('copy retry was lost')
    expect(await Promise.race([retried.promise, Promise.resolve(missed)])).toEqual(
      new Set(['chat', 'copied-during-sweep'])
    )
  } finally {
    abort.abort()
    vi.useRealTimers()
  }
})

it('makes the next hourly sweep due when a targeted retry times out', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const abort = new AbortController()
  const copied = Promise.withResolvers<(id: string) => void>()
  const store = partialRuntimeStore({ getSettings: () => ({ deleteOrcaChatsWithWorkspace: true }) })
  const schedule = new ChatHistorySweepSchedule(store, abort.signal, (listener) => {
    copied.resolve(listener)
    return () => {}
  })
  const empty = { deleted: 0, failed: 0, freedBytes: 0 }
  const firstRunAt = Date.parse('2026-12-01T09:00:00Z')
  const unfinished = Promise.withResolvers<ChatHistorySweepParts>()
  vi.mocked(deleteChatHistoryOfDeletedWorkspaces)
    .mockResolvedValueOnce({ transcripts: empty, orcaChats: { ...empty, skipped: ['chat'] } })
    .mockReturnValueOnce(unfinished.promise)
  try {
    await schedule.sweepIfDue('startup', firstRunAt)
    expect(schedule.isDue('hourly', firstRunAt + 60 * 60_000)).toBe(false)
    ;(await copied.promise)('chat')
    await vi.advanceTimersByTimeAsync(10 * 60_000 + 15 * 60_000)
    unfinished.resolve({ transcripts: empty, orcaChats: empty })
    expect(schedule.isDue('hourly', firstRunAt + 60 * 60_000)).toBe(true)
  } finally {
    abort.abort()
    vi.useRealTimers()
  }
})
