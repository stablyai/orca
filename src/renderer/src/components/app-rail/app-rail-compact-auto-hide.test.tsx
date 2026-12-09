// @vitest-environment happy-dom

import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { selectAppRailCompactAutoHide } from './app-rail-layout'
import { PEEK_OPEN_DELAY_MS } from './use-app-rail-auto-hide'
import type * as AppRailMoreMenu from './AppRailMoreMenu'

const rail = vi.hoisted(() => ({ capacity: Number.POSITIVE_INFINITY }))

// happy-dom lays nothing out, so the measured slot count is driven directly.
vi.mock('./AppRailMoreMenu', async (importActual) => ({
  ...(await importActual<typeof AppRailMoreMenu>()),
  useAppRailSlotCapacity: () => rail.capacity
}))

import { AppRail } from './AppRail'

function setRailSettings(overrides: Record<string, unknown> = {}): void {
  useAppStore.setState({
    settings: {
      ...getDefaultSettings('/home/test'),
      experimentalAppRail: true,
      appRailAutoHide: true,
      ...overrides
    },
    activeView: 'terminal',
    sidebarBody: 'workspaces',
    sidebarOpen: true
  })
}

beforeEach(() => {
  rail.capacity = Number.POSITIVE_INFINITY
  setRailSettings()
})

afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.useRealTimers()
})

function renderRail(): void {
  render(
    <TooltipProvider>
      <AppRail listVisible />
    </TooltipProvider>
  )
}

const nav = (): HTMLElement | null => document.querySelector('[data-app-rail-compact]')
const autoHideNav = (): HTMLElement | null =>
  document.querySelector('[data-app-rail-auto-hide] nav')
const toolbar = (): HTMLElement | null => document.querySelector('[role="toolbar"]')

it('keeps the full-height column and roomy spacing when the opt-in is unset', () => {
  renderRail()
  const railNav = autoHideNav()
  expect(railNav).not.toBeNull()
  expect(railNav?.getAttribute('data-app-rail-compact')).toBeNull()
  expect(railNav?.className).toContain('top-1.5')
  expect(railNav?.className).toContain('bottom-1.5')
  expect(toolbar()?.className).toContain('justify-between')
  expect(toolbar()?.className).not.toContain('gap-1.5')
  expect(document.querySelector('[data-app-rail-compact-divider]')).toBeNull()
})

it('renders the centered content-hugging pill with the divider when opted in', () => {
  setRailSettings({ appRailCompactAutoHide: true })
  renderRail()
  const railNav = nav()
  expect(railNav).not.toBeNull()
  expect(railNav?.getAttribute('data-app-rail-compact')).toBe('true')
  expect(railNav?.className).toContain('top-1/2')
  expect(railNav?.className).toContain('-translate-y-1/2')
  expect(railNav?.className).toContain('will-change-transform')
  expect(railNav?.className).toContain('w-11')
  expect(railNav?.className).not.toContain('bottom-1.5')
  expect(toolbar()?.className).toContain('gap-1.5')
  expect(toolbar()?.className).not.toContain('justify-between')
  expect(document.querySelector('[data-app-rail-compact-divider]')).not.toBeNull()
})

it('drops the click-eating edge lip in compact mode while the passive trigger still opens the rail', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  setRailSettings({ appRailCompactAutoHide: true })
  renderRail()
  expect(document.querySelector('[data-app-rail-edge-lip]')).toBeNull()
  act(() => {
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: 10, clientY: 0, buttons: 0 }))
  })
  act(() => {
    vi.advanceTimersByTime(PEEK_OPEN_DELAY_MS)
  })
  expect(document.querySelector('[data-app-rail-auto-hide="peeking"]')).not.toBeNull()
})

it('keeps the edge lip in non-compact auto-hide mode', () => {
  renderRail()
  expect(document.querySelector('[data-app-rail-edge-lip]')).not.toBeNull()
})

it('reads the saved opt-in independently of auto-hide so the Settings toggle reflects it', () => {
  const state = useAppStore.getState()
  expect(
    selectAppRailCompactAutoHide({
      settings: {
        ...state.settings,
        experimentalAppRail: true,
        appRailAutoHide: false,
        appRailCompactAutoHide: true
      }
    })
  ).toBe(true)
  expect(
    selectAppRailCompactAutoHide({
      settings: { ...state.settings, experimentalAppRail: true, appRailAutoHide: true }
    })
  ).toBe(false)
})
