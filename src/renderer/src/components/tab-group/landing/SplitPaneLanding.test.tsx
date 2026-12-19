// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import {
  getOverlayFocusOwners,
  getOverlayFocusSources
} from '@/lib/overlay-interaction/overlay-focus-ownership'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { SplitPaneLanding } from './SplitPaneLanding'

beforeEach(() => {
  Object.defineProperty(window, 'api', { configurable: true, value: { ui: {} } })
  const rect = new DOMRect(0, 0, 300, 400)
  const rects: DOMRectList = {
    length: 1,
    0: rect,
    item: (index) => (index === 0 ? rect : null),
    [Symbol.iterator]: () => [rect][Symbol.iterator]()
  }
  vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue(rects)
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('treats the inline launcher list as page content while its chevron dropdown still owns overlay focus until dismissed', async () => {
  const user = userEvent.setup()
  render(
    <TooltipProvider>
      <textarea aria-label="Sibling chat composer" />
      <SplitPaneLanding worktreeId="wt" groupId="g" autoFocus onClosePane={() => undefined} />
    </TooltipProvider>
  )

  const composer = screen.getByRole('textbox', { name: 'Sibling chat composer' })
  const searchInput = screen.getByRole('combobox')
  const inlineList = screen.getByRole('listbox')
  expect(inlineList.getClientRects().length).toBeGreaterThan(0)

  expect(hasVisibleOverlay()).toBe(false)
  expect(getOverlayFocusSources()).toEqual([])
  expect(getOverlayFocusOwners(composer)).toEqual([])

  await user.click(screen.getByRole('button', { name: 'Choose agent' }))
  const menu = await screen.findByRole('menu')

  expect(hasVisibleOverlay()).toBe(true)
  expect(getOverlayFocusSources()).toEqual([menu])
  expect(getOverlayFocusOwners(composer)).toEqual([menu])

  await user.keyboard('{Escape}')
  await waitFor(() => {
    expect(screen.queryByRole('menu')).toBeNull()
  })

  expect(hasVisibleOverlay()).toBe(false)
  expect(getOverlayFocusSources()).toEqual([])
  expect(getOverlayFocusOwners(composer)).toEqual([])
  expect(document.activeElement).toBe(searchInput)
})
