// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import {
  ignoreAgentInputFocusOutside,
  ignoreAgentInputWindowBlur
} from './agent-input-overlay-dismissal'

afterEach(() => {
  document.body.replaceChildren()
})

it('keeps an open launch card menu alive when clicking or focusing a plugin panel surface', () => {
  const pluginSurface = document.createElement('div')
  pluginSurface.setAttribute('data-plugin-panel-surface', 'plugin:local.sideby-sessions/sessions')
  const guest = document.createElement('button')
  pluginSurface.append(guest)
  document.body.append(pluginSurface)

  // Without an open launch card, clicking the plugin panel still dismisses normal menus.
  const withoutCardEvent = new CustomEvent('dismissableLayer.pointerDownOutside', {
    cancelable: true,
    detail: { originalEvent: { target: guest } }
  })
  const handler = vi.fn()
  ignoreAgentInputFocusOutside(handler)(withoutCardEvent)
  expect(withoutCardEvent.defaultPrevented).toBe(false)
  expect(handler).toHaveBeenCalledTimes(1)

  // With an open launch card, outside focus/pointerdown on the plugin panel is prevented.
  const launchCard = document.createElement('div')
  launchCard.setAttribute('data-agent-launch-card', '')
  document.body.append(launchCard)

  const withCardEvent = new CustomEvent('dismissableLayer.pointerDownOutside', {
    cancelable: true,
    detail: { originalEvent: { target: guest } }
  })
  ignoreAgentInputFocusOutside(handler)(withCardEvent)
  expect(withCardEvent.defaultPrevented).toBe(true)
  expect(handler).toHaveBeenCalledTimes(1)

  // Window blur while the plugin panel holds focus is ignored only while the launch card is open.
  guest.focus()
  const setOpen = vi.fn()
  const guardedSetOpen = ignoreAgentInputWindowBlur(setOpen)
  const prevDescriptor = Object.getOwnPropertyDescriptor(window, 'event')
  Object.defineProperty(window, 'event', {
    configurable: true,
    get: () => ({ type: 'blur', target: window })
  })
  try {
    guardedSetOpen(false)
    expect(setOpen).not.toHaveBeenCalled()

    launchCard.style.display = 'none'
    guardedSetOpen(false)
    expect(setOpen).toHaveBeenCalledWith(false)
  } finally {
    if (prevDescriptor) {
      Object.defineProperty(window, 'event', prevDescriptor)
    } else {
      delete (window as { event?: unknown }).event
    }
  }
})
