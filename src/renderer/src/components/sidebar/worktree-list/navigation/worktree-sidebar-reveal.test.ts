// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  getRevealBoundsVisibility,
  revealElementInScrollContainer
} from './worktree-sidebar-reveal'

const VIEWPORT_HEIGHT = 300
const TOAST_HEIGHT = 46

function rect(top: number, bottom: number): DOMRect {
  return new DOMRect(0, top, 200, bottom - top)
}

// A 30px row whose bottom edge touches the viewport's: on screen, but under the bottom toast.
function mountRowUnderToast(): { container: HTMLElement; row: HTMLElement } {
  const slot = document.createElement('div')
  slot.setAttribute('data-sidebar-projects-list', '')
  slot.style.setProperty('--projects-list-bottom-inset', `${TOAST_HEIGHT}px`)
  const container = document.createElement('div')
  Object.defineProperty(container, 'clientHeight', { value: VIEWPORT_HEIGHT })
  container.getBoundingClientRect = () => rect(0, VIEWPORT_HEIGHT)
  const row = document.createElement('div')
  row.getBoundingClientRect = () => rect(VIEWPORT_HEIGHT - 30, VIEWPORT_HEIGHT)
  container.append(row)
  slot.append(container)
  document.body.append(slot)
  return { container, row }
}

afterEach(() => {
  document.body.replaceChildren()
})

describe('sidebar reveal under the bottom toast', () => {
  it('treats a row behind the toast as hidden', () => {
    const { container } = mountRowUnderToast()
    const bounds = { start: VIEWPORT_HEIGHT - 30, end: VIEWPORT_HEIGHT }
    expect(getRevealBoundsVisibility(container, bounds)).toBe('hidden')
  })

  it('scrolls the row up until it clears the toast', () => {
    const { container, row } = mountRowUnderToast()
    const scrollTo = vi.fn()
    expect(revealElementInScrollContainer(container, row, 'auto', undefined, scrollTo)).toBe(true)
    expect(scrollTo).toHaveBeenCalledWith(TOAST_HEIGHT, 'auto')
  })
})
