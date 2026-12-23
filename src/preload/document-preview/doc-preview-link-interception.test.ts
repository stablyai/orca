// @vitest-environment happy-dom
import type { Window as HappyDOMWindow } from 'happy-dom'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { handleDocPreviewLinkClick } from './doc-preview-link-interception'

beforeAll(() => {
  // A link the preview leaves alone would otherwise make happy-dom load the page.
  const { happyDOM }: Window & { happyDOM?: HappyDOMWindow['happyDOM'] } = window
  if (happyDOM) {
    happyDOM.settings.navigation.disableMainFrameNavigation = true
  }
})

afterEach(() => {
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

/** A reader's click on a link with these attributes; returns what the preview did with it. */
function clickLink(attributes: string, onPageClick?: (event: Event) => void) {
  document.body.innerHTML = `<a ${attributes}>Pain points</a>`
  const anchor = document.querySelector('a')!
  const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {})
  const report = vi.fn()
  const event = new MouseEvent('click', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'isTrusted', { value: true })
  document.addEventListener('click', (click) => handleDocPreviewLinkClick(click, report), {
    capture: true,
    once: true
  })
  if (onPageClick) {
    anchor.addEventListener('click', onPageClick)
  }
  anchor.dispatchEvent(event)
  return { href: anchor.href, assign, report, prevented: event.defaultPrevented }
}

// The guest denies every new window, so a sibling link meant for a new tab did nothing (#32166, #34057).
it('opens a sibling document linked with target="_blank" in the preview', () => {
  const { href, assign, report, prevented } = clickLink('href="detail.html#pain" target=" _Blank "')

  expect(report).not.toHaveBeenCalled()
  expect(prevented).toBe(true)
  expect(assign).toHaveBeenCalledWith(new URL('detail.html#pain', window.location.href).toString())
  expect(href).toBe(new URL('detail.html#pain', window.location.href).toString())
})

it('leaves a sibling link without a target to the guest', () => {
  const { assign, report, prevented } = clickLink('href="detail.html#pain"')

  expect(report).not.toHaveBeenCalled()
  expect(prevented).toBe(false)
  expect(assign).not.toHaveBeenCalled()
})

it('leaves a target="_blank" sibling link the page cancels to the page', () => {
  const { assign } = clickLink('href="photo.jpg" target="_blank"', (event) =>
    event.preventDefault()
  )

  expect(assign).not.toHaveBeenCalled()
})

it('leaves a target="_blank" sibling download to the guest', () => {
  const { assign, prevented } = clickLink('href="data.csv" target="_blank" download')

  expect(prevented).toBe(false)
  expect(assign).not.toHaveBeenCalled()
})
