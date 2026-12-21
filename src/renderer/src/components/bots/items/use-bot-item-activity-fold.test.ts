// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { botItemActivity } from '../../../../../shared/bots/bot-item-activity'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import type { BotItemEvent } from '../../../../../shared/bots/bot-items'
import { useBotItemActivityFold } from './use-bot-item-activity-fold'

afterEach(() => {
  cleanup()
  document.body.innerHTML = ''
})

const BOT = { kind: 'bot' as const, botId: 'bot-a', chatId: 'chat-home' }
const OWNER = { kind: 'owner' as const }

function makeEntries(events: BotItemEvent[]) {
  return botItemActivity(makeTestBotItem(1, { uid: 'item-1' }), events)
}

it('transitions cached open to fresh before-entry when a reply arrives, unless waitingLoading or manually opened', () => {
  const list = document.createElement('div')
  document.body.appendChild(list)
  const listRef = { current: list }
  const readerMovedRef = { current: false }

  const cachedEvents: BotItemEvent[] = [
    { id: 'e1', kind: 'commented', actor: BOT, at: 1, data: { text: 'Initial bot update' } }
  ]
  const freshEvents: BotItemEvent[] = [
    ...cachedEvents,
    { id: 'e2', kind: 'commented', actor: OWNER, at: 2, data: { text: 'Reply on another device' } },
    { id: 'e3', kind: 'commented', actor: BOT, at: 3, data: { text: 'Follow-up update' } }
  ]

  const { result, rerender } = renderHook(
    ({
      events,
      refreshed,
      waitingLoading = false
    }: {
      events: BotItemEvent[]
      refreshed: boolean
      waitingLoading?: boolean
    }) =>
      useBotItemActivityFold({
        listRef,
        entries: makeEntries(events),
        initialScrollPosition: 'last-reply',
        viewer: { shareViewer: undefined },
        waitingLoading,
        refreshed,
        readerMovedRef
      }),
    { initialProps: { events: cachedEvents, refreshed: false, waitingLoading: false } }
  )

  expect(result.current.earlierFolded).toBe(false)
  expect(result.current.expandFromIndex).toBe(0)

  // Waiting for an earlier ask delays the fresh fold update until waitingLoading clears.
  rerender({ events: freshEvents, refreshed: true, waitingLoading: true })
  expect(result.current.earlierFolded).toBe(false)

  rerender({ events: freshEvents, refreshed: true, waitingLoading: false })
  expect(result.current.earlierFolded).toBe(true)
  expect(result.current.earlierCount).toBe(2)
  expect(result.current.shownEntries.map((entry) => entry.key)).toEqual(['e3'])
  expect(result.current.expandFromIndex).toBe(2)
})

it('does not refold on cached open to fresh read after the user manually expanded', () => {
  const list = document.createElement('div')
  document.body.appendChild(list)
  const listRef = { current: list }
  const readerMovedRef = { current: false }
  const onExpandEarlier = vi.fn()

  const cachedEvents: BotItemEvent[] = [
    { id: 'e1', kind: 'commented', actor: BOT, at: 1, data: { text: 'Initial bot update' } }
  ]
  const freshEvents: BotItemEvent[] = [
    ...cachedEvents,
    { id: 'e2', kind: 'commented', actor: OWNER, at: 2, data: { text: 'Reply on another device' } },
    { id: 'e3', kind: 'commented', actor: BOT, at: 3, data: { text: 'Follow-up update' } }
  ]

  const { result, rerender } = renderHook(
    ({ events, refreshed }: { events: BotItemEvent[]; refreshed: boolean }) =>
      useBotItemActivityFold({
        listRef,
        entries: makeEntries(events),
        initialScrollPosition: 'last-reply',
        viewer: { shareViewer: undefined },
        waitingLoading: false,
        refreshed,
        onExpandEarlier,
        readerMovedRef
      }),
    { initialProps: { events: cachedEvents, refreshed: false, waitingLoading: false } }
  )

  act(() => {
    result.current.expandEarlier()
  })
  expect(onExpandEarlier).toHaveBeenCalledTimes(1)

  rerender({ events: freshEvents, refreshed: true, waitingLoading: false })
  expect(result.current.earlierFolded).toBe(false)
})
