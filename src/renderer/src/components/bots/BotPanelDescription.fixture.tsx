import { defineFixture } from '../../component-fixtures/component-fixture'
import { BotPanelFrame, botPanelPage } from '../../component-fixtures/fixture-bot-panel'
import {
  DESCRIPTION,
  assertNarrowWithItems,
  descriptionHome,
  ITEMS,
  outer,
  stubHomePanel,
  wait,
  waitFor
} from '../../component-fixtures/fixture-bot-description'
import { setBotHostListing } from '@/lib/bot-catalog-snapshot'

const home = descriptionHome

/** Home tab with a custom SOUL.md description while Home Chat has messages. */
export const custom = home({ width: 340, soul: DESCRIPTION })

/** Narrow widths with items: description, filter, gear and more all visible without overflow. */
export const customNarrow = home({
  width: 260,
  soul: DESCRIPTION,
  items: ITEMS,
  caption: true,
  afterLoad: (frame) => assertNarrowWithItems(frame, true)
})
export const customBreakpoint = home({
  width: 284,
  soul: DESCRIPTION,
  items: ITEMS,
  caption: true,
  afterLoad: (frame) => assertNarrowWithItems(frame, true)
})
export const customWideNarrow = home({
  width: 320,
  soul: DESCRIPTION,
  items: ITEMS,
  caption: true,
  afterLoad: (frame) => assertNarrowWithItems(frame, false)
})

/** Panel widths bracketing the real @container threshold (283 px compact vs 284 px wide). */
export const itemsBreakpoint286 = home({
  width: 286,
  soul: DESCRIPTION,
  items: ITEMS,
  caption: true,
  afterLoad: (frame) => assertNarrowWithItems(frame, true)
})
export const itemsBreakpoint300 = home({
  width: 300,
  soul: DESCRIPTION,
  items: ITEMS,
  caption: true,
  afterLoad: (frame) => assertNarrowWithItems(frame, true)
})
export const itemsBreakpoint306 = home({
  width: 306,
  soul: DESCRIPTION,
  items: ITEMS,
  caption: true,
  afterLoad: (frame) => assertNarrowWithItems(frame, true)
})
export const itemsBreakpoint307 = home({
  width: 307,
  soul: DESCRIPTION,
  items: ITEMS,
  caption: true,
  afterLoad: (frame) => assertNarrowWithItems(frame, false)
})
export const itemsBreakpoint308 = home({
  width: 308,
  soul: DESCRIPTION,
  items: ITEMS,
  caption: true,
  afterLoad: (frame) => assertNarrowWithItems(frame, false)
})

/** Empty, title-only and starter SOUL.md hide the description row. */
export const emptySoul = home({ width: 340, soul: '', hasDescription: false })
export const titleOnlySoul = home({
  width: 340,
  soul: '# Marketing - X-Manager\n',
  hasDescription: false
})
export const starterSoul = home({
  width: 340,
  soul: '# Marketing - X-Manager\n\nDescribe Old Name here: what it is for, how it talks, and what it must never do.\n',
  hasDescription: false
})

/** Two lines clamped at the narrow width, with the whole description on hover. */
export const narrowHoverTooltip = defineFixture({
  width: outer(260),
  store: botPanelPage(true, 'working'),
  setup: stubHomePanel(DESCRIPTION),
  interact: async (frame) => {
    const description = await waitFor(frame, '[data-bot-description]')
    description.dispatchEvent(
      new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' })
    )
    await wait(1100)
  },
  render: () => <BotPanelFrame />
})

/** ... and on keyboard focus. */
export const narrowFocusTooltip = defineFixture({
  width: outer(260),
  store: botPanelPage(true, 'working'),
  setup: stubHomePanel(DESCRIPTION),
  interact: async (frame) => {
    const description = await waitFor(frame, '[data-bot-description]')
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
    description.focus()
    await wait(400)
  },
  render: () => <BotPanelFrame />
})

/** The description in the pinned header while the item list scrolls under it. */
export const scrolled = home({
  width: 340,
  soul: DESCRIPTION,
  items: ITEMS,
  afterLoad: async (frame) => {
    const scroller = frame.querySelector<HTMLElement>('[data-bot-items-scroller]')
    if (scroller) {
      scroller.scrollTop = 140
    }
    await wait(300)
  }
})

/** A row focused after scrolling to the end lands below the taller pinned header. */
export const focusedRow = home({
  width: 340,
  soul: DESCRIPTION,
  items: ITEMS,
  afterLoad: async (frame) => {
    const scroller = frame.querySelector<HTMLElement>('[data-bot-items-scroller]')
    if (scroller) {
      scroller.scrollTop = scroller.scrollHeight
    }
    await wait(100)
    frame.querySelectorAll<HTMLElement>('[data-bot-item-open]')[1]?.focus({ focusVisible: true })
    await wait(300)
  }
})

/** The Chats tab's offline header keeps its old layout and shows no description. */
export const chatsOffline = defineFixture({
  width: outer(340),
  store: { ...botPanelPage(true, 'working'), rightSidebarTab: 'bot-chats' },
  setup: () => {
    stubHomePanel(DESCRIPTION)()
    setBotHostListing({ hosts: [{ hostId: 'local', state: 'offline' }], updateNeeded: [] })
  },
  interact: async () => {
    await wait(500)
  },
  render: () => <BotPanelFrame />
})
