// @vitest-environment happy-dom
import { createElement } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CollapsedSidebarHeaderWidthContext } from '@/app-shell/chrome/CollapsedSidebarHeaderSpacer'
import { useAppStore } from '@/store'
import { START_PAGE_FRAME_ID, StartPageFrame } from './StartPageFrame'

const initial = useAppStore.getState()

beforeEach(() => {
  useAppStore.setState({ ...initial, rightSidebarOpen: false }, true)
})

afterEach(() => {
  cleanup()
  useAppStore.setState(initial, true)
})

describe('StartPageFrame top strip drag regions', () => {
  it('keeps the floating right sidebar toggle and collapsed left controls outside the drag strip when the right sidebar is closed', () => {
    const { container } = render(
      createElement(
        CollapsedSidebarHeaderWidthContext.Provider,
        { value: 120 },
        createElement(StartPageFrame, { reserveCollapsedSidebarHeaderSpace: true })
      )
    )

    const strip = container.querySelector(`[data-tab-group-strip-id="${START_PAGE_FRAME_ID}"]`)
    expect(strip).not.toBeNull()
    expect(strip?.hasAttribute('data-shell-top-strip')).toBe(true)
    // Electron drag hit-testing ignores z-index and applies in DOM order, so dragging the whole strip swallows clicks on floating toggles.
    expect(strip?.className).not.toContain('-webkit-app-region:drag')

    const children = Array.from(strip?.children ?? []) as HTMLElement[]
    expect(children).toHaveLength(3)
    expect(children[0]?.style.width).toBe('120px')
    expect(children[0]?.hasAttribute('data-terminal-focus-release-surface')).toBe(false)
    expect(children[1]?.getAttribute('data-terminal-focus-release-surface')).toBe('true')
    expect(children[2]?.hasAttribute('data-window-controls-inset')).toBe(true)
    expect(children[2]?.className).toContain('[-webkit-app-region:no-drag]')
    expect(children[2]?.className).toContain('w-[calc(40px+var(--window-controls-width,0px))]')
  })

  it('drops the right toggle spacer while the right sidebar is open', () => {
    const { container } = render(
      createElement(StartPageFrame, { reserveCollapsedSidebarHeaderSpace: false })
    )

    const strip = container.querySelector(`[data-tab-group-strip-id="${START_PAGE_FRAME_ID}"]`)
    expect(strip?.querySelector('[data-window-controls-inset]')).not.toBeNull()

    act(() => {
      useAppStore.setState({ rightSidebarOpen: true })
    })

    expect(strip?.querySelector('[data-window-controls-inset]')).toBeNull()
    expect(strip?.querySelector('[data-terminal-focus-release-surface="true"]')).not.toBeNull()
  })
})
