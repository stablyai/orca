import { describe, expect, it } from 'vitest'
import { INITIAL_MOBILE_VIEW, withSupportedGroupBy } from './workspace-view-settings'

describe('withSupportedGroupBy', () => {
  it('draws a remembered Host grouping by project and keeps the other settings', () => {
    const remembered = {
      ...INITIAL_MOBILE_VIEW,
      groupBy: 'host',
      sortBy: 'name',
      collapsedGroups: ['repo:a']
    } as unknown as typeof INITIAL_MOBILE_VIEW
    expect(withSupportedGroupBy(remembered)).toEqual({
      ...remembered,
      groupBy: 'repo'
    })
  })
})
