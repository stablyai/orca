import { expect, it } from 'vitest'
import type { AppState } from '@/store/types'
import { useAppStore } from '@/store/index'
import { canShowRightSidebarForView } from '@/store/slices/right-sidebar/right-sidebar-visibility'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { selectShownRailDestinationsKey, shouldShowCalendarRailPage } from './app-rail-destinations'

const shownWith = (overrides: Partial<NonNullable<AppState['settings']>>): string[] =>
  selectShownRailDestinationsKey({
    settings: { ...getDefaultSettings('/fixture-home'), ...overrides }
  }).split(',')

it('hides Calendar & To-Do on the rail by default and shows it only when showCalendarButton is true', () => {
  expect(shownWith({})).not.toContain('calendar')
  expect(shownWith({ showCalendarButton: undefined })).not.toContain('calendar')
  expect(shownWith({ showCalendarButton: false })).not.toContain('calendar')
  expect(shownWith({ showCalendarButton: true })).toContain('calendar')
  expect(
    shouldShowCalendarRailPage({
      ...getDefaultSettings('/fixture-home'),
      showCalendarButton: true
    })
  ).toBe(true)
})

it('suppresses the right sidebar file tree while viewing Calendar & To-Do', () => {
  expect(canShowRightSidebarForView('calendar')).toBe(false)
  expect(canShowRightSidebarForView('terminal')).toBe(true)
})

it('breaks the Calendar -> Plugins/Mobile -> Calendar close cycle when Calendar is disabled', () => {
  const settings = { ...getDefaultSettings('/fixture-home'), showCalendarButton: true }
  useAppStore.setState({
    activeView: 'terminal',
    previousViewBeforeCalendar: 'terminal',
    previousViewBeforePlugins: 'terminal',
    previousViewBeforeMobile: 'terminal',
    settings
  })

  // Calendar -> Plugins -> Calendar, then disable Calendar.
  useAppStore.getState().openCalendarPage()
  useAppStore.getState().openPluginsPage()
  useAppStore.getState().openCalendarPage()
  useAppStore.setState({ settings: { ...settings, showCalendarButton: false } })

  useAppStore.getState().closeCalendarPage()
  expect(useAppStore.getState().activeView).toBe('plugins')
  useAppStore.getState().closePluginsPage()
  expect(useAppStore.getState().activeView).toBe('terminal')

  // Equivalent Mobile sequence.
  useAppStore.setState({ settings: { ...settings, showCalendarButton: true } })
  useAppStore.getState().openCalendarPage()
  useAppStore.getState().openMobilePage()
  useAppStore.getState().openCalendarPage()
  useAppStore.setState({ settings: { ...settings, showCalendarButton: false } })

  useAppStore.getState().closeCalendarPage()
  expect(useAppStore.getState().activeView).toBe('mobile')
  useAppStore.getState().closeMobilePage()
  expect(useAppStore.getState().activeView).toBe('terminal')
})
