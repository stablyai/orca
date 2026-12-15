import { existsSync, rmSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { getConflictResolutions } from '../../../../shared/source-control/listing/source-control-entry-actions'
import { getStatus } from '../status/status-read'
import { createConflictingRebaseRepo } from './rebase-real-git.test-fixture'
import { resolveConflict } from './staging'

describe('resolveConflict on a real merge conflict', () => {
  const tempPaths: string[] = []

  afterEach(() => {
    for (const path of tempPaths.splice(0)) {
      rmSync(path, { recursive: true, force: true })
    }
  })

  /** Merging main into feature leaves a.txt both modified and new.txt both added. */
  function createMergeConflicts() {
    const { repoPath, git, write } = createConflictingRebaseRepo(tempPaths)
    for (const branch of ['main', 'feature']) {
      git('checkout', '--quiet', branch)
      write('new.txt', `${branch}\n`)
      git('add', 'new.txt')
      git('commit', '--quiet', '-m', `${branch} new`)
    }
    expect(() => git('merge', 'main')).toThrow()
    return { repoPath, git }
  }

  it.each([
    { path: 'a.txt', kind: 'both_modified', file: 'present', resolution: 'mark_resolved' },
    { path: 'new.txt', kind: 'both_added', file: 'present', resolution: 'mark_resolved' },
    { path: 'a.txt', kind: 'both_modified', file: 'missing', resolution: 'keep_deletion' },
    { path: 'new.txt', kind: 'both_added', file: 'missing', resolution: 'keep_deletion' }
  ] as const)(
    '$kind with the file $file offers and applies only $resolution',
    async ({ path, kind, file, resolution }) => {
      const { repoPath, git } = createMergeConflicts()
      if (file === 'missing') {
        unlinkSync(join(repoPath, path))
      }

      const before = (await getStatus(repoPath)).entries.find((e) => e.path === path)
      expect(before).toMatchObject({ conflictKind: kind, conflictStatus: 'unresolved' })
      expect(before && getConflictResolutions(before)).toEqual([resolution])

      await resolveConflict(repoPath, path, resolution)

      const kept = file === 'present'
      expect(git('ls-files', '--unmerged', '--', path)).toBe('')
      expect(git('ls-files', '--stage', '--', path) !== '').toBe(kept)
      expect(existsSync(join(repoPath, path))).toBe(kept)
    }
  )
})
