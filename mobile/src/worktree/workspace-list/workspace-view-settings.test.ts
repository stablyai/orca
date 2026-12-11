import { describe, expect, it } from 'vitest'
import { getMobileWorkspaceLineageGroupKey } from '../agent-lineage/mobile-workspace-lineage'
import {
  applyDesktopViewSettings,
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

  it('defaults a missing filterProjectGroupIds on a version-1 cache to an empty selection', () => {
    const remembered = JSON.parse(
      JSON.stringify({
        ...INITIAL_MOBILE_VIEW,
        filters: { ...INITIAL_MOBILE_VIEW.filters }
      })
    ) as MobileViewState
    delete (remembered.filters as { filterProjectGroupIds?: string[] }).filterProjectGroupIds
    expect(withSupportedGroupBy(remembered).filters.filterProjectGroupIds).toEqual([])
  })

  it('migrates legacy mobile lineage collapse keys to desktop lineage keys on load', () => {
    const legacy = [
      'workspace-lineage:%7Crepo-a%3A%3A%2Flocal%2Fa',
      'workspace-lineage:runtime%3Aremote-1%7Crepo-a%3A%3A%2Fsrv%2Frepo-a'
    ]
    const expected = [
      getMobileWorkspaceLineageGroupKey({ worktreeId: 'repo-a::/local/a' }),
      getMobileWorkspaceLineageGroupKey({
        worktreeId: 'repo-a::/srv/repo-a',
        hostId: 'runtime:remote-1'
      })
    ]
    expect(expected).toEqual([
      'lineage:repo-a::/local/a',
      'lineage:runtime:remote-1|repo-a::/srv/repo-a'
    ])
    expect(
      withSupportedGroupBy({ ...INITIAL_MOBILE_VIEW, collapsedGroups: legacy }).collapsedGroups
    ).toEqual(expected)
    expect(
      applyDesktopViewSettings(INITIAL_MOBILE_VIEW, { collapsedGroups: legacy }).collapsedGroups
    ).toEqual(expected)
  })
})
