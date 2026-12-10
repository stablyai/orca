import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createWindowsTrayClickRouter } from './windows-tray-click-router'

const ANCHOR = { x: 1700, y: 1044, width: 24, height: 24 }

function setup(options: { open?: boolean; delayMs?: number } = {}) {
  let open = options.open ?? false
  const actions = {
    clickCloses: vi.fn(() => open),
    openPanel: vi.fn(() => {
      open = true
    }),
    closePanel: vi.fn(() => {
      open = false
    }),
    openWindow: vi.fn()
  }
  const router = createWindowsTrayClickRouter(actions, options.delayMs ?? 500)
  return { actions, router, isOpen: () => open }
}

describe('createWindowsTrayClickRouter', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('opens the panel once the double-click time passes', () => {
    const { actions, router } = setup()
    router.click(ANCHOR)
    vi.advanceTimersByTime(499)
    expect(actions.openPanel).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(actions.openPanel).toHaveBeenCalledWith(ANCHOR)
    expect(actions.openWindow).not.toHaveBeenCalled()
  })

  it('opens Orca on a double click without ever opening the panel', () => {
    const { actions, router } = setup()
    router.click(ANCHOR)
    vi.advanceTimersByTime(200)
    router.doubleClick()
    vi.advanceTimersByTime(1000)
    expect(actions.openPanel).not.toHaveBeenCalled()
    expect(actions.openWindow).toHaveBeenCalledTimes(1)
  })

  it('ignores a second click while the first is still waiting', () => {
    const { actions, router } = setup()
    router.click(ANCHOR)
    router.click(ANCHOR)
    vi.advanceTimersByTime(500)
    expect(actions.openPanel).toHaveBeenCalledTimes(1)
    expect(actions.closePanel).not.toHaveBeenCalled()
  })

  it('closes an open panel at once, and a following double click opens Orca', () => {
    const { actions, router, isOpen } = setup({ open: true })
    router.click(ANCHOR)
    expect(isOpen()).toBe(false)
    router.doubleClick()
    vi.advanceTimersByTime(1000)
    expect(actions.openPanel).not.toHaveBeenCalled()
    expect(actions.openWindow).toHaveBeenCalledTimes(1)
  })

  it('drops a waiting open when cancelled, as a right click does', () => {
    const { actions, router } = setup()
    router.click(ANCHOR)
    router.cancel()
    vi.advanceTimersByTime(1000)
    expect(actions.openPanel).not.toHaveBeenCalled()
  })

  it('with no delay, opens at once and a double click closes that panel', () => {
    const { actions, router, isOpen } = setup({ delayMs: 0 })
    router.click(ANCHOR)
    vi.advanceTimersByTime(0)
    expect(isOpen()).toBe(true)
    router.doubleClick()
    expect(isOpen()).toBe(false)
    expect(actions.openWindow).toHaveBeenCalledTimes(1)
  })
})
