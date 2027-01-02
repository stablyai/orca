import { describe, expect, it } from 'vitest'
import { getWorkspaceSpaceFilteredSummary } from './workspace-space-filtered-summary'

describe('getWorkspaceSpaceFilteredSummary', () => {
  it('marks unfiltered state when query is blank and onlyDeletable is false', () => {
    const summary = getWorkspaceSpaceFilteredSummary(
      [{ status: 'ok', sizeBytes: 1024 }],
      '   ',
      false
    )
    expect(summary).toEqual({
      isFiltered: false,
      matchingCount: 1,
      measuredCount: 1,
      measuredBytes: 1024
    })
  })

  it('activates when query or onlyDeletable is set and handles zero matches', () => {
    expect(getWorkspaceSpaceFilteredSummary([], 'C:\\', false)).toEqual({
      isFiltered: true,
      matchingCount: 0,
      measuredCount: 0,
      measuredBytes: 0
    })

    expect(getWorkspaceSpaceFilteredSummary([], '', true)).toEqual({
      isFiltered: true,
      matchingCount: 0,
      measuredCount: 0,
      measuredBytes: 0
    })
  })

  it('sums only successfully scanned rows and excludes failed or unavailable scans', () => {
    const summary = getWorkspaceSpaceFilteredSummary(
      [
        { status: 'ok', sizeBytes: 500 },
        { status: 'missing', sizeBytes: 999 },
        { status: 'unavailable', sizeBytes: 123 },
        { status: 'error', sizeBytes: 456 },
        { status: 'ok', sizeBytes: 1500 }
      ],
      'worktree',
      false
    )

    expect(summary).toEqual({
      isFiltered: true,
      matchingCount: 5,
      measuredCount: 2,
      measuredBytes: 2000
    })
  })
})
