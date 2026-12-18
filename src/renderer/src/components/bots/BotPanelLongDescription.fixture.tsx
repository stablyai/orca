import { defineFixture } from '../../component-fixtures/component-fixture'
import { BotPanelFrame, botPanelPage } from '../../component-fixtures/fixture-bot-panel'
import {
  DESCRIPTION,
  LONG_DESCRIPTION,
  LONG_DESCRIPTION_MARKER,
  outer,
  setCaption,
  stubHomePanel,
  wait,
  waitFor
} from '../../component-fixtures/fixture-bot-description'

/** The end marker is visible inside the scrollable full-text tooltip after scrolling to the bottom. */
function markerVisibleIn(element: HTMLElement, marker: string): boolean {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent ?? ''
    const index = text.lastIndexOf(marker)
    if (index === -1) {
      continue
    }
    const range = document.createRange()
    range.setStart(node, index)
    range.setEnd(node, index + marker.length)
    const rect = range.getBoundingClientRect()
    const box = element.getBoundingClientRect()
    return rect.width > 0 && rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1
  }
  return false
}

function dispatchKey(target: HTMLElement, key: string, shiftKey = false): boolean {
  return target.dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, shiftKey })
  )
}

function longDescriptionFrame() {
  return (
    <div>
      <div className="w-[340px]">
        <BotPanelFrame />
      </div>
      <div data-bot-fixture-caption="" className="pt-1 text-2xs text-muted-foreground" />
    </div>
  )
}

/** The pointer hover path: the tooltip is bounded, hoverable and scrollable to its end. */
function longDescriptionFixture({ toBottom }: { toBottom: boolean }) {
  return defineFixture({
    width: outer(340),
    store: botPanelPage(true, 'working'),
    setup: stubHomePanel(LONG_DESCRIPTION),
    interact: async (frame) => {
      const description = await waitFor(frame, '[data-bot-description]')
      const length = description.textContent?.length ?? 0
      if (length <= 10_000) {
        throw new Error(`Expected a long first paragraph, got ${length} chars`)
      }
      description.dispatchEvent(
        new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' })
      )
      await wait(1100)
      const tooltip = await waitFor(document, '[data-slot="tooltip-content"]')
      const scroll = tooltip.firstElementChild
      if (!(scroll instanceof HTMLElement)) {
        throw new Error('Missing tooltip scroll body')
      }
      const style = getComputedStyle(tooltip)
      const rect = tooltip.getBoundingClientRect()
      if (style.pointerEvents === 'none') {
        throw new Error('Tooltip content still has pointer-events: none')
      }
      if (
        rect.height > 341 ||
        rect.top < 0 ||
        rect.bottom > window.innerHeight ||
        scroll.getBoundingClientRect().height > 321
      ) {
        throw new Error(`Tooltip is not bounded to the viewport: ${JSON.stringify(rect)}`)
      }
      if (scroll.scrollHeight <= scroll.clientHeight) {
        throw new Error(
          `Long tooltip is not scrollable: ${scroll.scrollHeight}/${scroll.clientHeight}`
        )
      }
      if (toBottom) {
        scroll.scrollTop = scroll.scrollHeight
        await wait(150)
        if (scroll.scrollTop + scroll.clientHeight < scroll.scrollHeight - 1) {
          throw new Error('Tooltip did not scroll to the end')
        }
        if (!markerVisibleIn(scroll, LONG_DESCRIPTION_MARKER)) {
          throw new Error('End of the long description is not visible after scrolling')
        }
      } else if (markerVisibleIn(scroll, LONG_DESCRIPTION_MARKER)) {
        throw new Error('End marker should be below the fold before scrolling')
      }
      setCaption(
        frame,
        `SOUL ${length} chars · pointer hover tooltip ${scroll.clientHeight}/${scroll.scrollHeight} px · ${toBottom ? 'scrolled to end: marker visible' : 'top shown; end below fold'}`
      )
    },
    render: longDescriptionFrame
  })
}

/** A ~10,000+ char first paragraph: hover keeps the tooltip open and scrollable to its end. */
export const longDescriptionTop = longDescriptionFixture({ toBottom: false })
export const longDescriptionBottom = longDescriptionFixture({ toBottom: true })

/** Keyboard focus stays on the trigger and Arrow/Page/Home/End keys scroll the open tooltip. */
export const longDescriptionKeyboard = defineFixture({
  width: outer(340),
  store: botPanelPage(true, 'working'),
  setup: stubHomePanel(LONG_DESCRIPTION),
  interact: async (frame) => {
    const description = await waitFor(frame, '[data-bot-description]')
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
    description.focus()
    const tooltip = await waitFor(document, '[data-slot="tooltip-content"]')
    if (document.activeElement !== description) {
      throw new Error('Focus left the description trigger on focus')
    }
    const scroll = tooltip.firstElementChild
    if (!(scroll instanceof HTMLElement)) {
      throw new Error('Missing tooltip scroll body')
    }
    if (scroll.scrollHeight <= scroll.clientHeight) {
      throw new Error(
        `Long keyboard tooltip is not scrollable: ${scroll.scrollHeight}/${scroll.clientHeight}`
      )
    }
    if (markerVisibleIn(scroll, LONG_DESCRIPTION_MARKER)) {
      throw new Error('End marker should be below the fold before scrolling')
    }
    if (dispatchKey(description, 'ArrowDown')) {
      throw new Error('ArrowDown was not consumed while the tooltip is scrollable')
    }
    await wait(50)
    if (scroll.scrollTop <= 0) {
      throw new Error('ArrowDown did not scroll the tooltip')
    }
    if (dispatchKey(description, 'ArrowUp')) {
      throw new Error('ArrowUp was not consumed while the tooltip is scrollable')
    }
    if (scroll.scrollTop !== 0) {
      throw new Error(`ArrowUp did not return the tooltip to the top: ${scroll.scrollTop}`)
    }
    if (dispatchKey(description, 'PageDown')) {
      throw new Error('PageDown was not consumed while the tooltip is scrollable')
    }
    if (scroll.scrollTop <= 0) {
      throw new Error('PageDown did not scroll the tooltip')
    }
    if (dispatchKey(description, 'Home') || scroll.scrollTop !== 0) {
      throw new Error('Home did not return the tooltip to the top')
    }
    if (dispatchKey(description, 'End')) {
      throw new Error('End was not consumed while the tooltip is scrollable')
    }
    await wait(50)
    if (scroll.scrollTop + scroll.clientHeight < scroll.scrollHeight - 1) {
      throw new Error('End did not scroll the tooltip to the bottom')
    }
    if (!markerVisibleIn(scroll, LONG_DESCRIPTION_MARKER)) {
      throw new Error('End marker is not visible in the tooltip viewport')
    }
    if (document.activeElement !== description) {
      throw new Error('Focus left the description trigger while scrolling')
    }
    if (!document.body.contains(tooltip) || tooltip.getAttribute('data-state') === 'closed') {
      throw new Error('Tooltip closed while scrolling with keys')
    }
    setCaption(
      frame,
      `keyboard focus kept on trigger · tooltip ${scroll.clientHeight}/${scroll.scrollHeight} px · End reached: marker visible`
    )
  },
  render: longDescriptionFrame
})

/** Closed long description for real-browser keyboard input verification. */
export const longDescriptionKeyboardReady = defineFixture({
  width: outer(340),
  store: botPanelPage(true, 'working'),
  setup: stubHomePanel(LONG_DESCRIPTION),
  interact: async (frame) => {
    const description = await waitFor(frame, '[data-bot-description]')
    const length = description.textContent?.length ?? 0
    if (length <= 10_000) {
      throw new Error(`Expected a long first paragraph, got ${length} chars`)
    }
    setCaption(frame, `SOUL ${length} chars · closed · real keyboard input`)
  },
  render: longDescriptionFrame
})

/** A short description keeps the normal one-shot tooltip without scrolling. */
export const shortDescriptionTooltip = defineFixture({
  width: outer(340),
  store: botPanelPage(true, 'working'),
  setup: stubHomePanel(DESCRIPTION),
  interact: async (frame) => {
    const description = await waitFor(frame, '[data-bot-description]')
    description.dispatchEvent(
      new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' })
    )
    await wait(1100)
    const tooltip = await waitFor(document, '[data-slot="tooltip-content"]')
    if (tooltip.scrollHeight > tooltip.clientHeight + 1) {
      throw new Error('Short description tooltip should not scroll')
    }
  },
  render: () => <BotPanelFrame />
})
