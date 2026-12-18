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
        `SOUL ${length} chars · tooltip ${scroll.clientHeight}/${scroll.scrollHeight} px · ${toBottom ? 'scrolled to end: marker visible' : 'top shown; end below fold'}`
      )
    },
    render: () => (
      <div>
        <div className="w-[340px]">
          <BotPanelFrame />
        </div>
        <div data-bot-fixture-caption="" className="pt-1 text-2xs text-muted-foreground" />
      </div>
    )
  })
}

/** A ~10,000+ char first paragraph: the tooltip is bounded, hoverable and scrollable to its end. */
export const longDescriptionTop = longDescriptionFixture({ toBottom: false })
export const longDescriptionBottom = longDescriptionFixture({ toBottom: true })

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
