import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import type { BotPanelOpen } from './use-bot-items-page-landing'

// Back from Settings: the page's own Back claim closes the pager, which leaves the panel only when
// the open is direct.
let mockBack: (() => boolean) | null = null
const listClose = vi.fn()
vi.mock('../navigation/use-back-claim', () => ({
  useBackClaim: (claim: (() => boolean) | null) => {
    mockBack = claim
  }
}))
vi.mock('../components/bottom-drawer/BottomDrawer', () => ({
  useOptionPager: () => ({
    page: 'settings',
    open: vi.fn(),
    show: vi.fn(),
    forget: vi.fn(),
    close: listClose
  })
}))

const { isDirectBotPanelOpen, useBotItemsPageLanding, useBotPanelPager } =
  await import('./use-bot-items-page-landing')

/** Opens the panel on `open` as MobileBotPanel does, and presses Back once. */
function backFrom(open: BotPanelOpen, docked = false) {
  const onClose = vi.fn()
  listClose.mockClear()
  function Panel() {
    const pager = useBotPanelPager(isDirectBotPanelOpen(open, docked), onClose)
    useBotItemsPageLanding(open, pager)
    return null
  }
  act(() => {
    create(createElement(Panel))
  })
  act(() => {
    mockBack?.()
  })
  return { leftPanel: onClose.mock.calls.length, toList: listClose.mock.calls.length }
}

describe("Back from a bot's settings", () => {
  it('pops to the Items list when settings open without naming the chat beneath', () => {
    // What the row's "…" opened before: Back showed the Items list first.
    expect(backFrom({ settings: undefined })).toEqual({ leftPanel: 0, toList: 1 })
  })

  it("leaves the page in one step when a row's \u201c\u2026\u201d opened it over the chat", () => {
    expect(backFrom({ settings: undefined, fromChat: true })).toEqual({ leftPanel: 1, toList: 0 })
  })

  it('keeps the list behind when docked beside the chat, which is still on show', () => {
    expect(backFrom({ settings: undefined, fromChat: true }, true)).toEqual({
      leftPanel: 0,
      toList: 1
    })
  })
})
