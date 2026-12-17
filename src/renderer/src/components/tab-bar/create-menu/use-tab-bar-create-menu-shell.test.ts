// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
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
