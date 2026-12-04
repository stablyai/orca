// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../../shared/bot-types'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import type { BotItemFreshRead } from './use-bot-item-view'
import { useMarkBotItemDisplayed } from './use-mark-bot-item-displayed'

const KEY = 'local\u0000bot-a\u0000uid-1'
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only these bot fields.
const bot = { id: 'bot-a', hostId: 'local', itemsSeen: 5 } as Bot & { hostId: 'local' }

let focused = true
let readAt = 0

const landed = (fields: Partial<BotItem>): BotItemFreshRead => ({
  key: KEY,
  item: makeTestBotItem(1, { status: 'needs_you', ...fields }),
  readAt: ++readAt
})

const marks = () => useAppStore.getState().botItemActivityMarks

function render(initial: BotItemFreshRead | null, owner: Bot = bot) {
  return renderHook(
    ({ read, of }: { read: BotItemFreshRead | null; of: Bot }) =>
      useMarkBotItemDisplayed(of, 'uid-1', read),
    { initialProps: { read: initial, of: owner } }
  )
}

beforeEach(() => {
  focused = true
  vi.spyOn(document, 'hasFocus').mockImplementation(() => focused)
  useAppStore.setState({ botItemActivityMarks: {} })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('marks only the shown item, at the version its read landed with', () => {
  render(landed({ othersLastEventId: 'e9' }))
  expect(marks()).toEqual({ [KEY]: { seen: 9 } })
})

it('writes nothing for a version the bot cursor already reads', () => {
  render(landed({ othersLastEventId: 'e4' }))
  expect(marks()).toEqual({})
})

it('writes nothing for an item that no longer needs you, or another bot', () => {
  render(landed({ othersLastEventId: 'e9', status: 'done' }))
  render(landed({ othersLastEventId: 'e9', owner: { botId: 'bot-b', name: 'Other' } }))
  expect(marks()).toEqual({})
})

it('waits while the window is behind others, then reads it on coming back', () => {
  focused = false
  render(landed({ othersLastEventId: 'e9' }))
  expect(marks()).toEqual({})
  focused = true
  act(() => {
    window.dispatchEvent(new Event('focus'))
  })
  expect(marks()).toEqual({ [KEY]: { seen: 9 } })
})

it('leaves an Unread of the version it already read, and reads the next version', () => {
  const view = render(landed({ othersLastEventId: 'e9' }))
  act(() => {
    useAppStore.getState().applyBotItemActivityMarks({ [KEY]: { seen: 9, unread: 9 } })
  })
  // The same version read again (a refresh) keeps the Unread.
  view.rerender({ read: landed({ othersLastEventId: 'e9' }), of: bot })
  expect(marks()).toEqual({ [KEY]: { seen: 9, unread: 9 } })
  // A newer event on it is new to the owner: it is read, and the older Unread no longer stands.
  view.rerender({ read: landed({ othersLastEventId: 'e11' }), of: bot })
  expect(marks()).toEqual({ [KEY]: { seen: 11 } })
})

it.each([
  ['closes', landed({ othersLastEventId: 'e10', status: 'done' })],
  ['is gone', null]
])('drops a version waiting for the window once the item %s', (_label, after) => {
  focused = false
  const view = render(landed({ othersLastEventId: 'e9' }))
  view.rerender({ read: after, of: bot })
  focused = true
  act(() => {
    window.dispatchEvent(new Event('focus'))
  })
  expect(marks()).toEqual({})
})
