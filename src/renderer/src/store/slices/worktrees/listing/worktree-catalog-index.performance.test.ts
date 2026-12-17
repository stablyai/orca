import { expect, it } from 'vitest'
import type { Worktree } from '../../../../../../shared/worktree/types'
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
  const rows = [{ id: 'a' } as Worktree]
  const start = { untouched, local: rows }
  expect(getCachedHasAnyWorktrees(start)).toBe(true)
  reads = 0
  const both = replaceRecordEntries(start, [['remote', rows]])
  expect(getCachedHasAnyWorktrees(both)).toBe(true)
  const remote = replaceRecordEntries(both, [['local', []]])
  expect(getCachedHasAnyWorktrees(remote)).toBe(true)
  const empty = replaceRecordEntries(remote, [['remote', null]])
  expect(getCachedHasAnyWorktrees(empty)).toBe(false)
  expect(reads).toBe(0)
  expect(getCachedHasAnyWorktrees(start)).toBe(true)
  expect(getCachedHasAnyWorktrees({ ...start, local: [] })).toBe(false)
})
