import { afterEach, expect, it, vi } from 'vitest'
import type { KeyboardLayoutChangeEvent } from '../../../../shared/keybindings/keyboard-layout-events'
import type { KeyboardLayoutSnapshot } from '../../../../shared/keybindings/keyboard-layout-snapshot'
import { getLayoutCharacterForCode, prefetchLayoutCharacters } from './layout-base-character'
import { createOptionAsAltProbe } from './option-as-alt-probe'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

// PR #69551: Option detection and shifted characters doubled the native work on every focus.
it('reads once per focus or refresh and discards a late result after switching layouts', async () => {
  vi.useFakeTimers()
  const changes = new Set<(event: KeyboardLayoutChangeEvent) => void>()
  const requests: ((snapshot: KeyboardLayoutSnapshot | null) => void)[] = []
  const app = {
    onKeyboardLayoutChanged(callback: (event: KeyboardLayoutChangeEvent) => void) {
      changes.add(callback)
      return () => changes.delete(callback)
    },
    getKeyboardLayoutSnapshot: () =>
      new Promise<KeyboardLayoutSnapshot | null>((resolve) => requests.push(resolve)),
    getKeyboardInputSourceId: async () => 'com.apple.keylayout.US'
  }
  vi.stubGlobal(
    'window',
    Object.assign(new EventTarget(), { navigator: { userAgent: 'Mac' }, api: { app } })
  )
  const probe = createOptionAsAltProbe()
  prefetchLayoutCharacters()
  const us = {
    inputSourceId: 'com.apple.keylayout.US',
    keyCharacters: { Digit2: { unmodified: '2', shifted: '@' } }
  }
  for (const resolve of requests.splice(0)) {
    resolve(us)
  }
  await vi.advanceTimersByTimeAsync(0)

  for (let i = 0; i < 10; i++) {
    window.dispatchEvent(new Event('focus'))
    expect(requests).toHaveLength(i + 1)
    if (i < 9) {
      requests[i](us)
    }
    await vi.advanceTimersByTimeAsync(0)
  }
  for (const notify of changes) {
    notify({ phase: 'invalidated', generation: 1 })
  }
  window.dispatchEvent(new Event('focus'))
  expect(requests).toHaveLength(10)
  for (const notify of changes) {
    notify({ phase: 'refresh', generation: 1 })
  }
  expect(requests).toHaveLength(11)
  requests[10]({
    inputSourceId: 'com.apple.keylayout.German',
    keyCharacters: { Digit2: { unmodified: '2', shifted: '"' } }
  })
  await vi.advanceTimersByTimeAsync(0)
  requests[9](us)
  await vi.advanceTimersByTimeAsync(0)
  expect(probe.getCurrent()).toBe('non-us')
  expect(getLayoutCharacterForCode('Digit2', true)).toBe('"')

  window.dispatchEvent(new Event('focus'))
  requests[11](null)
  await vi.advanceTimersByTimeAsync(0)
  expect(probe.getCurrent()).toBe('us')
  probe.dispose()
  window.dispatchEvent(new Event('focus'))
  expect(requests).toHaveLength(13)
  requests[12](us)
  await vi.advanceTimersByTimeAsync(0)
  expect(getLayoutCharacterForCode('Digit2', true)).toBe('@')
})
