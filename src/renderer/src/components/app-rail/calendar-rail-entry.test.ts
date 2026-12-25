import { expect, it } from 'vitest'
import type { AppState } from '@/store/types'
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
