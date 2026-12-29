// @vitest-environment happy-dom
import { act, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { measureSidebarBotsMaxHeight } from '../sidebar-section-measurements'
import { useWorkspaceSidebarResize } from './use-workspace-sidebar-resize'

const ZOOM = 1.25

function Shell(): React.JSX.Element {
  const { containerRef, onResizeStart } = useWorkspaceSidebarResize(true)
  return (
    <div ref={containerRef}>
      <button type="button" onMouseDown={onResizeStart} />
    </div>
  )
}

afterEach(() => vi.restoreAllMocks())

it('saves a zoomed sidebar drag in the sidebar own pixels', () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      disconnect(): void {}
    }
  )
  act(() => useAppStore.setState({ sidebarWidth: 280 }))
  const { getByRole } = render(<Shell />)
  const handle = getByRole('button')
  const shell = handle.parentElement!
  Object.defineProperty(shell, 'currentCSSZoom', { value: ZOOM })
  vi.spyOn(shell, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 350, 900))

  fireEvent.mouseDown(handle, { clientX: 350 })
  fireEvent.mouseMove(window, { clientX: 400 })
  fireEvent.mouseUp(window)

  expect(useAppStore.getState().sidebarWidth).toBe(320)
  vi.unstubAllGlobals()
})

it('limits a zoomed Threads section by the free height in its own pixels', () => {
  document.body.innerHTML =
    '<div><div data-sidebar-projects-list class="hidden"></div><section data-sidebar-threads-split></section></div>'
  const section = document.querySelector('section')!
  Object.defineProperty(section, 'currentCSSZoom', { value: ZOOM })
  Object.defineProperty(section, 'offsetHeight', { value: 200 })
  vi.spyOn(section, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 350, 250))
  vi.spyOn(section.parentElement!, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 0, 350, 500)
  )

  expect(measureSidebarBotsMaxHeight(section)).toBe(400)
})
