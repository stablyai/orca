// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { applyUIZoom, syncZoomCSSVar } from './ui-zoom'

afterEach(() => {
  document.documentElement.style.removeProperty('--ui-zoom-factor')
  vi.unstubAllGlobals()
})

// The desktop overlay sync (#64648) repeated main's startup alignment and wrote the CSS fallback inline.
it('mirrors restored zoom without republishing it and repairs stale CSS even at the live level', () => {
  const levels: number[] = []
  const chrome: number[] = []
  vi.stubGlobal('api', {
    ui: {
      getZoomLevel: () => levels.at(-1) ?? 0,
      setZoomLevel: (level: number) => levels.push(level),
      syncWindowChrome: (factor: number) => chrome.push(factor)
    }
  })
  const style = document.documentElement.style
  syncZoomCSSVar()
  expect(style.getPropertyValue('--ui-zoom-factor')).toBe('')
  applyUIZoom(1)
  expect(style.getPropertyValue('--ui-zoom-factor')).toBe('1.2')
  style.removeProperty('--ui-zoom-factor')
  applyUIZoom(1)
  expect(style.getPropertyValue('--ui-zoom-factor')).toBe('1.2')
  style.removeProperty('--ui-zoom-factor')
  syncZoomCSSVar()
  expect(style.getPropertyValue('--ui-zoom-factor')).toBe('1.2')
  applyUIZoom(0)
  expect(style.getPropertyValue('--ui-zoom-factor')).toBe('')
  expect(levels).toEqual([1, 0])
  expect(chrome).toEqual([1.2, 1.2, 1])
})
