// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { useTabBarCreateMenuShell } from './use-tab-bar-create-menu-shell'

afterEach(() => {
  cleanup()
  document.body.replaceChildren()
  vi.useRealTimers()
})

it('drops canceled New Tab focus without replaying it on the next close', () => {
  vi.useFakeTimers()
  const { result } = renderHook(useTabBarCreateMenuShell)
  const menu = result.current
  const newer = document.body.appendChild(document.createElement('input'))
  const target = document.body.appendChild(document.createElement('input'))
  const canceled = new Event('close', { cancelable: true })
  canceled.preventDefault()
  newer.focus()
  menu.queueFocusAfterNewTabMenuClose(() => target.focus(), true)
  menu.handleNewTabMenuCloseAutoFocus(canceled, false)
  expect(document.activeElement).toBe(newer)

  menu.queueFocusAfterNewTabMenuClose(() => target.focus())
  menu.handleNewTabMenuCloseAutoFocus(canceled, false)
  menu.handleNewTabMenuCloseAutoFocus(new Event('close'), true)
  vi.advanceTimersToNextFrame()
  expect(document.activeElement).toBe(newer)

  const ordinary = new Event('close', { cancelable: true })
  menu.queueFocusAfterNewTabMenuClose(() => target.focus())
  menu.handleNewTabMenuCloseAutoFocus(ordinary, false)
  vi.advanceTimersToNextFrame()
  expect(ordinary.defaultPrevented).toBe(true)
  expect(document.activeElement).toBe(target)
})

it('cancels the outstanding host retry on interrupted close', () => {
  vi.useFakeTimers()
  const { result } = renderHook(useTabBarCreateMenuShell)
  const menu = result.current
  menu.queueNewActiveTerminalFocusAfterNewTabMenuClose()
  menu.handleNewTabMenuCloseAutoFocus(new Event('close'), false)
  vi.advanceTimersToNextFrame()
  expect(vi.getTimerCount()).toBe(1)
  const canceled = new Event('close', { cancelable: true })
  canceled.preventDefault()
  menu.handleNewTabMenuCloseAutoFocus(canceled, false)
  expect(vi.getTimerCount()).toBe(0)
})

function terminalTarget(): HTMLTextAreaElement {
  const tab = document.body.appendChild(document.createElement('div'))
  tab.dataset.terminalTabId = 'new'
  const pane = tab.appendChild(document.createElement('div'))
  pane.dataset.leafId = 'leaf'
  const target = pane.appendChild(document.createElement('textarea'))
  target.className = 'xterm-helper-textarea'
  return target
}

it.each(['cancel', 'unmount', 'claim', 'unclaimed'])(
  'checks ownership through the final terminal frame (%s)',
  (action) => {
    vi.useFakeTimers()
    const { result } = renderHook(useTabBarCreateMenuShell)
    const menu = result.current
    const terminal = terminalTarget()
    menu.queueTerminalTabFocusAfterNewTabMenuClose('new')
    menu.handleNewTabMenuCloseAutoFocus(new Event('close'), false)
    vi.advanceTimersToNextFrame()
    if (action === 'cancel') {
      const canceled = new Event('close', { cancelable: true })
      canceled.preventDefault()
      menu.handleNewTabMenuCloseAutoFocus(canceled, false)
    } else if (action === 'unmount') {
      menu.clearPendingNewTabMenuFocusOnUnmount(null)
    } else if (action === 'claim') {
      vi.advanceTimersToNextFrame()
      const input = document.body.appendChild(document.createElement('input'))
      input.focus()
      input.blur()
    }
    vi.runAllTimers()
    expect(document.activeElement).toBe(action === 'unclaimed' ? terminal : document.body)
  }
)

it('stops waiting for the host as soon as another field takes focus', () => {
  vi.useFakeTimers()
  const { activeTabId, activeTabType } = useAppStore.getState()
  const { result } = renderHook(useTabBarCreateMenuShell)
  const input = document.body.appendChild(document.createElement('input'))
  terminalTarget()
  result.current.queueNewActiveTerminalFocusAfterNewTabMenuClose()
  result.current.handleNewTabMenuCloseAutoFocus(new Event('close'), false)
  vi.advanceTimersToNextFrame()
  input.focus()
  try {
    useAppStore.setState({ activeTabId: 'new', activeTabType: 'terminal' })
    vi.runAllTimers()
    expect(document.activeElement).toBe(input)
  } finally {
    useAppStore.setState({ activeTabId, activeTabType })
  }
})
