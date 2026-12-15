import { describe, expect, it } from 'vitest'
import { createDefaultWorkspaceCleanupFilterState } from '../../../../../shared/workspace-cleanup/workspace-cleanup-filter-model'
import { makeNamedFacets } from './workspace-cleanup-facet.test.fixture'
import { filterWorkspaceCleanupFacets } from './workspace-cleanup-query'

describe('filterWorkspaceCleanupFacets', () => {
  it('matches composed queries against macOS-decomposed names and keeps plain hits', () => {
    const facets = [
      makeNamedFacets('한글'.normalize('NFD')),
      makeNamedFacets('Café'.normalize('NFD'))
    ]
    const match = (query: string): string[] =>
      filterWorkspaceCleanupFacets(facets, {
        ...createDefaultWorkspaceCleanupFilterState(),
        query
      }).map((entry) => entry.displayName)

    expect(match('한글')).toEqual([facets[0].displayName])
    expect(match('café')).toEqual([facets[1].displayName])
    expect(match('cafe')).toEqual([facets[1].displayName])
  })
})
