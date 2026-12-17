import { expect, it } from 'vitest'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { makeWorktree } from '../worktree.test-fixture'
import { replaceRecordEntries } from '../../../record-transitions/keyed-record-transitions'
import { getCachedHasAnyWorktrees } from './worktree-catalog-index'

it('tracks populated repos across replacements and removals without rereading untouched buckets', () => {
  let reads = 0
  const untouched = new Proxy<Worktree[]>([], {
    get(target, key, receiver) {
      if (key === 'length') {
        reads++
      }
      return Reflect.get(target, key, receiver)
    }
  })
  const rows = [makeWorktree({ id: 'a', repoId: 'local' })]
  const start = { untouched, local: rows }
  expect(getCachedHasAnyWorktrees(start)).toBe(true)
  reads = 0
  const both = replaceRecordEntries<Worktree[]>(start, [['remote', rows]])
  expect(getCachedHasAnyWorktrees(both)).toBe(true)
  expect(reads).toBe(0)
  const remote = replaceRecordEntries<Worktree[]>(both, [['local', []]])
  expect(getCachedHasAnyWorktrees(remote)).toBe(true)
  const empty = replaceRecordEntries<Worktree[]>(remote, [['remote', null]])
  expect(getCachedHasAnyWorktrees(empty)).toBe(false)
  reads = 0
  const stillEmpty = replaceRecordEntries<Worktree[]>(empty, [['local', []]])
  expect(getCachedHasAnyWorktrees(stillEmpty)).toBe(false)
  expect(reads).toBe(0)
  expect(getCachedHasAnyWorktrees(start)).toBe(true)
  expect(getCachedHasAnyWorktrees({ ...start, local: [] })).toBe(false)
})
