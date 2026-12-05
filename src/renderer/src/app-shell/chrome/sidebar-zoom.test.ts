// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { publishSidebarZoom } from './sidebar-zoom'
import { applyUIZoom } from './ui-zoom'

let pageLevel = 0
Object.assign(window, {
  api: {
    ui: {
      getZoomLevel: () => pageLevel,
      setZoomLevel: (level: number) => (pageLevel = level),
      syncTrafficLights: vi.fn()
    }
  }
})
const ratio = (): number =>
  Number(document.documentElement.style.getPropertyValue('--sidebar-zoom-ratio'))

afterEach(() => {
  pageLevel = 0
  vi.unstubAllGlobals()
})

it('keeps the sidebar at its own zoom while UI zoom changes the page', () => {
  publishSidebarZoom(undefined)
  expect(ratio()).toBe(1)
  publishSidebarZoom(1)
  expect(ratio()).toBeCloseTo(1.2)
  applyUIZoom(1)
  expect(ratio()).toBe(1)
  applyUIZoom(2)
  expect(ratio()).toBeCloseTo(1 / 1.2)
})

it('follows UI zoom again once the sidebar level is cleared', () => {
  publishSidebarZoom(1)
  expect(ratio()).toBeCloseTo(1.2)
  publishSidebarZoom(undefined)
  expect(ratio()).toBe(1)
  applyUIZoom(1)
  expect(ratio()).toBe(1)
})

it('ignores the saved UI zoom in the web client, which renders at 100%', () => {
  vi.stubGlobal('__ORCA_WEB_CLIENT__', true)
  pageLevel = 2
  publishSidebarZoom(1)
  expect(ratio()).toBeCloseTo(1.2)
})
