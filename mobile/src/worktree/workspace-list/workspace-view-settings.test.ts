import { describe, expect, it } from 'vitest'
import {
  INITIAL_MOBILE_VIEW,
  withSupportedGroupBy,
  type MobileViewState
} from './workspace-view-settings'

describe('withSupportedGroupBy', () => {
  it('draws a remembered Host grouping by project and keeps the other settings', () => {
    // Parsed like the phone's persisted cache, which may hold a grouping the type no longer lists.
    const remembered: MobileViewState = JSON.parse(
      JSON.stringify({
        ...INITIAL_MOBILE_VIEW,
        groupBy: 'host',
        sortBy: 'name',
        collapsedGroups: ['repo:a']
      })
    )
    expect(withSupportedGroupBy(remembered)).toEqual({ ...remembered, groupBy: 'repo' })
  })
})
