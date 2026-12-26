import { existsSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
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
    return { repoPath, git, write }
  }

  it.each([
    { path: 'a.txt', kind: 'both_modified', file: 'present', resolution: 'mark_resolved' },
    { path: 'new.txt', kind: 'both_added', file: 'present', resolution: 'mark_resolved' },
    { path: 'a.txt', kind: 'both_modified', file: 'missing', resolution: 'keep_deletion' },
    { path: 'new.txt', kind: 'both_added', file: 'missing', resolution: 'keep_deletion' }
  ] as const)(
    '$kind with the file $file offers and applies only $resolution',
    async ({ path, kind, file, resolution }) => {
      const { repoPath, git, write } = createMergeConflicts()
      if (file === 'missing') {
        unlinkSync(join(repoPath, path))
      } else {
        write(path, 'resolved\n')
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

  it('refuses a file while markers from the conflict are left, but not for its own text', async () => {
    const { repoPath, git, write } = createConflictingRebaseRepo(tempPaths)
    const ownText = '<<<<<<< yours\nold\n=======\nnew\n>>>>>>> theirs\n'
    for (const branch of ['main', 'feature']) {
      git('checkout', '--quiet', branch)
      write('guide.md', `${branch}\n${ownText}${branch}\n`)
      git('add', 'guide.md')
      git('commit', '--quiet', '-m', `${branch} guide`)
    }
    expect(() => git('merge', 'main')).toThrow()

    const hunk = '<<<<<<< HEAD\nfeature\n=======\nmain\n>>>>>>> main\n'
    expect(readFileSync(join(repoPath, 'guide.md'), 'utf8')).toBe(`${hunk}${ownText}${hunk}`)

    write('guide.md', `both\n${ownText}${hunk}`)
    await expect(resolveConflict(repoPath, 'guide.md', 'mark_resolved')).rejects.toThrow(
      'guide.md still has conflict markers (lines 7, 11).'
    )
    expect(git('ls-files', '--unmerged', '--', 'guide.md')).not.toBe('')

    write('guide.md', `both\n${ownText}both\n`)
    await resolveConflict(repoPath, 'guide.md', 'mark_resolved')
    expect(git('ls-files', '--unmerged', '--', 'guide.md')).toBe('')
  })

  it('keeps an unresolved UTF-16 script out of the index until its conflict is fixed', async () => {
    const { repoPath, git, write } = createConflictingRebaseRepo(tempPaths)
    const script = join(repoPath, 'deploy.ps1')
    for (const branch of ['main', 'feature']) {
      git('checkout', '--quiet', branch)
      write('.gitattributes', '*.ps1 text working-tree-encoding=UTF-16 eol=crlf -diff\n')
      writeFileSync(script, `\uFEFFparam()\r\n$target = "${branch}"\r\n`, 'utf16le')
      git('add', '.gitattributes', 'deploy.ps1')
      git('commit', '--quiet', '-m', `${branch} script`)
    }
    expect(() => git('merge', 'main')).toThrow()
    expect(readFileSync(script, 'utf16le')).toContain('<<<<<<< HEAD')

    await expect(resolveConflict(repoPath, 'deploy.ps1', 'mark_resolved')).rejects.toThrow(
      'deploy.ps1 still has conflict markers (lines 2, 6).'
    )
    expect(git('ls-files', '--unmerged', '--', 'deploy.ps1')).not.toBe('')

    writeFileSync(script, '\uFEFFparam()\r\n$target = "fixed"\r\n', 'utf16le')
    await resolveConflict(repoPath, 'deploy.ps1', 'mark_resolved')
    expect(git('show', ':deploy.ps1')).toBe('param()\n$target = "fixed"\n')
  })
})
