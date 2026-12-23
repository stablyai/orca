import { afterEach, describe, expect, it, vi } from 'vitest'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { GENERAL_SETTING_ANCHORS } from './general-setting-anchors'
import { getGeneralPaneSearchEntries, getGeneralWorkspaceSearchDescriptors } from './general-search'

vi.mock('@/app-shell/platform/web-client-location', () => ({
  isWebClientLocation: vi.fn(() => false)
}))

afterEach(() => {
  vi.mocked(isWebClientLocation).mockReturnValue(false)
})

function hasProjectsDirectory(): boolean {
  return getGeneralWorkspaceSearchDescriptors().some(
    ({ sectionId }) => sectionId === GENERAL_SETTING_ANCHORS.projectsDir
  )
}

describe('Projects directory search entry', () => {
  it('is searchable in the desktop app', () => {
    expect(hasProjectsDirectory()).toBe(true)
    expect(getGeneralPaneSearchEntries().some((e) => e.title === 'Projects directory')).toBe(true)
  })

  it('is not offered in web clients, which hide the row', () => {
    vi.mocked(isWebClientLocation).mockReturnValue(true)
    expect(hasProjectsDirectory()).toBe(false)
    expect(getGeneralPaneSearchEntries().some((e) => e.title === 'Projects directory')).toBe(false)
  })
})
