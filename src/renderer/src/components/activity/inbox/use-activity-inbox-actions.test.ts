// @vitest-environment happy-dom

// A Mark all read failure toast outlives the inbox it came from: its Try again runs the inbox open when it is
// clicked, over that inbox's rows, and never reaches back into one that closed.
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ActivityInboxSelection } from './activity-inbox-selection'
import type * as BotItemReads from './activity-inbox-bot-item-reads'
import { useActivityInboxActions } from './use-activity-inbox-actions'

const retries = vi.hoisted((): (() => void)[] => [])
vi.mock('./activity-inbox-bot-item-reads', async (original) => ({
  ...(await original<typeof BotItemReads>()),
  readAllBotItemEntries: (
    _rows: unknown,
    _byBot: unknown,
    _recompute: unknown,
    retry: () => void
  ) => {
    retries.push(retry)
  }
}))

afterEach(() => {
  cleanup()
  retries.length = 0
})

function inbox() {
  const keepListed = vi.fn()
  const markAllThreadsRead = vi.fn()
  const view = renderHook(() =>
    useActivityInboxActions({
      entries: [],
      shownEntries: [],
      itemsByBot: new Map(),
      unreadItemRows: [],
      threadActions: { markThreadsRead: vi.fn(), markThreadsUnread: vi.fn(), markAllThreadsRead },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Mark all read never picks.
      selection: {} as ActivityInboxSelection,
      keepListed,
      openedKey: null,
      setOpened: vi.fn(),
      setPopoverItem: vi.fn()
    })
  )
  return { view, keepListed, markAllThreadsRead }
}

it("a toast's Try again runs the inbox open now, and nothing while none is", () => {
  const first = inbox()
  first.view.result.current.markAllRead()
  expect(first.markAllThreadsRead).toHaveBeenCalledTimes(1)
  const tryAgain = retries[0]
  first.view.unmount()

  tryAgain()
  expect(first.keepListed).toHaveBeenCalledTimes(1)
  expect(first.markAllThreadsRead).toHaveBeenCalledTimes(1)
  expect(retries).toHaveLength(1)

  const second = inbox()
  tryAgain()
  expect(first.markAllThreadsRead).toHaveBeenCalledTimes(1)
  expect(second.markAllThreadsRead).toHaveBeenCalledTimes(1)
  expect(second.keepListed).toHaveBeenCalledTimes(1)
  expect(retries).toHaveLength(2)
})
