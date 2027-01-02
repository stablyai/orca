// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { useCornerCards } from '@/lib/notifications/corner-card-turns'
import { useAppStore } from '@/store'
import { useLauncherIntro } from './launcher-intro'
import { UnifiedSidebarIntroHost } from './UnifiedSidebarIntroHost'

const DAY_MS = 24 * 60 * 60_000
const BREAK_MS = 4 * 60_000

let now = Date.UTC(2030, 0, 1)

function eligibleSettings(): GlobalSettings {
  return {
    ...getDefaultSettings('/home/test'),
    sidebarSectionsIntro: 'ready'
  }
}

function advanceClock(ms: number): void {
  now += ms
  vi.setSystemTime(now)
  act(() => {
    window.dispatchEvent(new Event('focus'))
  })
}

beforeEach(() => {
  now += 2 * DAY_MS
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now)
  useLauncherIntro.setState(useLauncherIntro.getInitialState(), true)
  useAppStore.setState(useAppStore.getInitialState(), true)
})

afterEach(() => {
  cleanup()
  useLauncherIntro.setState(useLauncherIntro.getInitialState(), true)
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('defers the offer off Tasks and re-arms its turn on returning to terminal', async () => {
  useAppStore.setState({
    activeView: 'tasks',
    taskPageData: { taskSource: 'jira' },
    settings: eligibleSettings()
  })
  render(createElement(UnifiedSidebarIntroHost))
  advanceClock(BREAK_MS)

  expect(useCornerCards.getState().waiting.has('unified-sidebar-intro')).toBe(false)
  expect(useCornerCards.getState().current).toBeNull()
  expect(screen.queryByRole('button', { name: 'Try it' })).toBeNull()

  act(() => useAppStore.setState({ activeView: 'terminal' }))
  advanceClock(BREAK_MS)
  expect(useCornerCards.getState().current).toBe('unified-sidebar-intro')
  await screen.findByRole('button', { name: 'Try it' })

  act(() => useAppStore.setState({ activeView: 'tasks' }))
  expect(useCornerCards.getState().current).toBeNull()
  expect(useCornerCards.getState().waiting.has('unified-sidebar-intro')).toBe(false)
  expect(screen.queryByRole('button', { name: 'Try it' })).toBeNull()

  now += 60_000
  vi.setSystemTime(now)
  act(() => useAppStore.setState({ activeView: 'terminal' }))
  expect(useCornerCards.getState().current).toBe('unified-sidebar-intro')
  await screen.findByRole('button', { name: 'Try it' })
})

it('keeps Tasks open when navigating to Tasks while Try it is saving', async () => {
  const settings = eligibleSettings()
  let resolveSave: ((saved: GlobalSettings) => void) | undefined
  let savedPatch: Partial<GlobalSettings> | undefined
  vi.stubGlobal('api', {
    settings: {
      set: (patch: Partial<GlobalSettings>) => {
        savedPatch = patch
        return new Promise<GlobalSettings>((resolve) => {
          resolveSave = resolve
        })
      }
    }
  })
  useAppStore.setState({ activeView: 'terminal', settings })
  render(createElement(UnifiedSidebarIntroHost))
  advanceClock(BREAK_MS)

  fireEvent.click(await screen.findByRole('button', { name: 'Try it' }))
  expect(useLauncherIntro.getState().saving).toBe(true)

  act(() => useAppStore.setState({ activeView: 'tasks', taskPageData: { taskSource: 'jira' } }))
  expect(screen.queryByRole('button', { name: 'Try it' })).toBeNull()

  await act(async () => {
    if (!resolveSave) {
      throw new Error('Expected settings.set to be called')
    }
    resolveSave({ ...settings, ...savedPatch })
    await Promise.resolve()
  })
  await vi.waitFor(() => {
    expect(useAppStore.getState().settings?.unifiedSidebarIntro).toBe('dismissed')
    expect(useLauncherIntro.getState().saving).toBe(false)
  })

  expect(useAppStore.getState().activeView).toBe('tasks')
  expect(useAppStore.getState().taskPageData).toEqual({ taskSource: 'jira' })
  expect(useAppStore.getState().settings?.experimentalUnifiedSidebar).toBe(true)
  expect(useAppStore.getState().startPages).toEqual([])
  expect(useLauncherIntro.getState().open).toBe(false)
})

it('opens the start page and launcher hint when Try it finishes on terminal', async () => {
  const settings = eligibleSettings()
  vi.stubGlobal('api', {
    settings: {
      set: (patch: Partial<GlobalSettings>) => Promise.resolve({ ...settings, ...patch })
    }
  })
  useAppStore.setState({
    activeView: 'terminal',
    sidebarOpen: false,
    sidebarBody: 'agents',
    settings
  })
  render(createElement(UnifiedSidebarIntroHost))
  advanceClock(BREAK_MS)

  fireEvent.click(await screen.findByRole('button', { name: 'Try it' }))
  await vi.waitFor(() => {
    expect(useAppStore.getState().settings?.unifiedSidebarIntro).toBe('dismissed')
    expect(useLauncherIntro.getState().saving).toBe(false)
  })

  expect(useAppStore.getState().activeView).toBe('terminal')
  expect(useAppStore.getState().settings?.experimentalUnifiedSidebar).toBe(true)
  expect(useAppStore.getState().sidebarBody).toBe('workspaces')
  expect(useAppStore.getState().sidebarOpen).toBe(true)
  expect(useAppStore.getState().startPages.some((page) => page.shown)).toBe(true)
  expect(useLauncherIntro.getState().open).toBe(true)
})
