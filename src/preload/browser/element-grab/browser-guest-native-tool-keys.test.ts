// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { installBrowserGuestNativeToolKeys } from './browser-guest-native-tool-keys'
import { BROWSER_INPUT_GUARD } from '../../../shared/browser/element-grab/browser-input-guard'
import {
  GRAB_CHORD_POLICY,
  GRAB_CHORD_REPORT
} from '../../../shared/browser/element-grab/browser-grab-native-keys'

it('claims the default worktree chord over a page text selection but leaves the grab chord to copy it', () => {
  const listeners = new Map<string, (payload: unknown) => void>()
  const reports: unknown[] = []
  installBrowserGuestNativeToolKeys({
    on: (channel, listener) => listeners.set(channel, listener),
    send: (channel, payload) => {
      if (channel === GRAB_CHORD_REPORT) {
        reports.push(payload)
      }
    }
  })
  listeners.get(BROWSER_INPUT_GUARD)?.({
    token: 'guard',
    revision: 1,
    suspended: false,
    nativeToken: null,
    chordToken: 'chord'
  })
  listeners.get(GRAB_CHORD_POLICY)?.({
    token: 'chord',
    revision: 1,
    enabled: true,
    grabBindings: ['Mod+C'],
    outsideFieldBindings: ['Mod+Shift+ArrowUp', 'Mod+Shift+ArrowDown'],
    platform: 'darwin'
  })
  reports.length = 0

  document.body.innerHTML = '<p>Release notes</p><button>Buy</button><input>'
  const range = document.createRange()
  range.selectNodeContents(document.querySelector('p')!)
  window.getSelection()?.addRange(range)
  const press = (target: HTMLElement, key: string, code: string, shift: boolean): boolean => {
    target.focus()
    const event = new KeyboardEvent('keydown', {
      key,
      code,
      metaKey: true,
      shiftKey: shift,
      bubbles: true,
      cancelable: true
    })
    Object.defineProperty(event, 'isTrusted', { value: true })
    target.dispatchEvent(event)
    return event.defaultPrevented
  }

  const button = document.querySelector('button')!
  expect(window.getSelection()?.toString()).toBe('Release notes')
  expect(press(button, 'ArrowDown', 'ArrowDown', true)).toBe(true)
  expect(press(button, 'c', 'KeyC', false)).toBe(false)
  expect(press(document.querySelector('input')!, 'ArrowDown', 'ArrowDown', true)).toBe(false)
  expect(reports).toEqual([
    {
      token: 'chord',
      revision: 1,
      input: {
        key: 'ArrowDown',
        code: 'ArrowDown',
        control: false,
        meta: true,
        alt: false,
        shift: true
      }
    }
  ])
})
