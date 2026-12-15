import { describe, expect, it } from 'vitest'
import { CodexAppServerFrameSizeError } from '../../app-server/codex-app-server-frame-size-error'
import {
  discoverCodexHistory,
  loadCodexHistory,
  loadCodexReceiptHistory
} from './codex-structured-thread-history-pages'
import { catchUpCodexThread } from './codex-structured-thread-catch-up'
import { chat, SESSION, THREAD, turn } from './codex-thread-catch-up-contract-test-fixture'

function paginatedConnection(
  turns: Record<string, unknown>[],
  options: { maxFullLimit?: number; maxSummaryLimit?: number }
) {
  const calls: { itemsView: unknown; limit: number; cursor: unknown }[] = []
  const newestFirst = turns.toReversed()
  return {
    calls,
    connection: {
      request: async (method: string, params?: Record<string, unknown>) => {
        expect(method).toBe('thread/turns/list')
        const limit = Number(params?.limit ?? 100)
        const itemsView = params?.itemsView
        calls.push({ itemsView, limit, cursor: params?.cursor ?? null })
        if (
          itemsView === 'full' &&
          options.maxFullLimit !== undefined &&
          limit > options.maxFullLimit
        ) {
          throw new CodexAppServerFrameSizeError(
            'thread/turns/list',
            300 * 1024 * 1024,
            256 * 1024 * 1024
          )
        }
        if (
          itemsView === 'summary' &&
          options.maxSummaryLimit !== undefined &&
          limit > options.maxSummaryLimit
        ) {
          throw new CodexAppServerFrameSizeError(
            'thread/turns/list',
            300 * 1024 * 1024,
            256 * 1024 * 1024
          )
        }
        const start = typeof params?.cursor === 'string' ? Number(params.cursor) : 0
        const data = newestFirst.slice(start, start + limit)
        return {
          data,
          nextCursor: start + limit < newestFirst.length ? String(start + limit) : null
        }
      }
    }
  }
}

describe('codex structured thread history pages oversized-frame recovery', () => {
  it('splits oversized full history pages into smaller slices and restores every turn in order', async () => {
    const turns = [turn(1), turn(2), turn(3), turn(4)]
    const { connection, calls } = paginatedConnection(turns, { maxFullLimit: 2 })
    const read = {
      connection,
      threadId: THREAD,
      signal: new AbortController().signal,
      deadline: Date.now() + 30_000,
      check: () => {}
    }

    const discovered = await discoverCodexHistory(read, {
      physicalCursor: { epoch: 'epoch-1', sequence: 0 },
      epoch: 'epoch-1',
      known: new Set(),
      terminal: new Set(),
      assistants: new Set(),
      openTools: new Set(),
      unresolvedIds: new Set(),
      nativePromptKeys: new Set(),
      hasRows: false,
      latest: null,
      latestPosition: null,
      importedAt: null,
      unresolvedOrigin: false
    })
    expect(discovered.pages).toHaveLength(1)

    const loaded: string[] = []
    for await (const item of loadCodexHistory(read, discovered.pages, async () => {})) {
      loaded.push(String(item.id))
    }

    expect(loaded).toEqual(['turn-1', 'turn-2', 'turn-3', 'turn-4'])
    expect(calls.filter((call) => call.itemsView === 'full').map((call) => call.limit)).toEqual([
      100, 2, 2
    ])
  })

  it('halves page size for receipt history and summary discovery when responses exceed frame cap', async () => {
    const turns = [turn(1), turn(2), turn(3)]
    const { connection, calls } = paginatedConnection(turns, {
      maxSummaryLimit: 2,
      maxFullLimit: 1
    })
    const read = {
      connection,
      threadId: THREAD,
      signal: new AbortController().signal,
      deadline: Date.now() + 30_000,
      check: () => {}
    }

    const receiptIds: string[] = []
    for await (const item of loadCodexReceiptHistory(read)) {
      receiptIds.push(String(item.id))
    }
    expect(receiptIds).toEqual(['turn-3', 'turn-2', 'turn-1'])
    expect(calls.some((call) => call.itemsView === 'full' && call.limit === 1)).toBe(true)

    const discovered = await discoverCodexHistory(read, {
      physicalCursor: { epoch: 'epoch-1', sequence: 0 },
      epoch: 'epoch-1',
      known: new Set(),
      terminal: new Set(),
      assistants: new Set(),
      openTools: new Set(),
      unresolvedIds: new Set(),
      nativePromptKeys: new Set(),
      hasRows: false,
      latest: null,
      latestPosition: null,
      importedAt: null,
      unresolvedOrigin: false
    })
    expect(discovered.order).toEqual(['turn-1', 'turn-2', 'turn-3'])
  })

  it('skips catch-up without failing session resume when even a single full turn exceeds the frame cap', async () => {
    const clock = { now: 1_700_000_000_000 }
    const fixture = await chat(clock)
    const { connection } = paginatedConnection([turn(1)], { maxFullLimit: 0 })

    const outcome = await catchUpCodexThread({
      connection,
      threadId: THREAD,
      sessionId: SESSION,
      sink: fixture.deferred.sink
    })

    expect(outcome).toBe(false)
  })
})
