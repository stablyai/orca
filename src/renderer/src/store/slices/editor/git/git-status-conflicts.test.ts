import { expect, it } from 'vitest'
import type { GitStatusEntry } from '#shared/git/status/git-status-types'
import { conflictsAfterStatus } from './git-status-conflicts'

const changed: GitStatusEntry = { path: 'a.ts', status: 'modified', area: 'staged' }
const conflicted: GitStatusEntry = {
  path: 'a.ts',
  status: 'modified',
  area: 'unstaged',
  conflictKind: 'both_modified',
  conflictStatus: 'unresolved'
}
// Frozen: the store compares the tracked map with the one before it.
const tracked = Object.freeze({ 'a.ts': 'both_modified' } as const)

it('marks a conflict git stopped reporting as resolved locally until its path is clean', () => {
  const during = conflictsAfterStatus(
    { entries: [changed], conflictOperation: 'merge' },
    'merge',
    tracked
  )
  expect(during.entries[0]).toMatchObject({
    conflictKind: 'both_modified',
    conflictStatus: 'resolved_locally',
    conflictStatusSource: 'session'
  })
  expect(during.tracked).toEqual(tracked)

  const clean = conflictsAfterStatus({ entries: [], conflictOperation: 'merge' }, 'merge', tracked)
  expect(clean.tracked).toEqual({})
})

it('does not call paths resolved when the operation ended without conflicts', () => {
  const aborted = conflictsAfterStatus(
    { entries: [changed], conflictOperation: 'unknown' },
    'merge',
    tracked
  )
  expect(aborted).toEqual({ entries: [changed], operation: 'unknown', tracked: {} })
})

it('keeps the operation and tracked paths when the status was cut short', () => {
  const capped = conflictsAfterStatus(
    { entries: [], conflictOperation: 'unknown', didHitLimit: true },
    'rebase',
    tracked
  )
  expect(capped).toEqual({ entries: [], operation: 'rebase', tracked })
})

it('leaves an unresolved conflict unresolved', () => {
  const { entries } = conflictsAfterStatus(
    { entries: [conflicted], conflictOperation: 'merge' },
    'merge',
    tracked
  )
  expect(entries).toEqual([{ ...conflicted, conflictStatusSource: 'git' }])
})

it('keeps tracked paths when no operation was known before', () => {
  const { tracked: kept } = conflictsAfterStatus(
    { entries: [changed], conflictOperation: 'unknown' },
    'unknown',
    tracked
  )
  expect(kept).toEqual(tracked)
})

it('keeps tracked paths while a conflict remains without a known operation', () => {
  const { entries } = conflictsAfterStatus(
    { entries: [changed, { ...conflicted, path: 'b.ts' }], conflictOperation: 'unknown' },
    'merge',
    tracked
  )
  expect(entries.map((entry) => entry.conflictStatus)).toEqual(['resolved_locally', 'unresolved'])
})
