import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { getConflictResolutions } from '#shared/source-control/listing/source-control-entry-actions'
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

  it.each(['mark_resolved', 'keep_deletion'] as const)(
    '%s works on a file outside the folders of a sparse checkout',
    async (resolution) => {
      const { repoPath, git, write } = createMergeConflicts()
      git('sparse-checkout', 'set', '--no-cone', '/src/')
      if (resolution === 'mark_resolved') {
        write('a.txt', 'resolved\n')
      } else {
        unlinkSync(join(repoPath, 'a.txt'))
      }

      await resolveConflict(repoPath, 'a.txt', resolution)

      const staged = resolution === 'mark_resolved' ? 'M ' : 'D '
      expect(git('status', '--porcelain', '--', 'a.txt')).toBe(`${staged} a.txt\n`)
    }
  )

  it.skipIf(process.platform === 'win32')(
    'keep_deletion leaves the moved copy when a symlink replaced the folder',
    async () => {
      const { repoPath, git, write } = createConflictingRebaseRepo(tempPaths)
      for (const branch of ['main', 'feature']) {
        git('checkout', '--quiet', branch)
        mkdirSync(join(repoPath, 'skills'), { recursive: true })
        write('skills/review.md', `${branch}\n`)
        git('add', 'skills')
        git('commit', '--quiet', '-m', `${branch} skill`)
      }
      expect(() => git('merge', 'main')).toThrow()
      renameSync(join(repoPath, 'skills'), join(repoPath, 'shared'))
      symlinkSync('shared', join(repoPath, 'skills'))
      write('shared/review.md', 'merged by hand\n')

      await resolveConflict(repoPath, 'skills/review.md', 'keep_deletion')

      expect(git('ls-files', '--stage', '--', 'skills/review.md')).toBe('')
      expect(existsSync(join(repoPath, 'shared/review.md'))).toBe(true)
      expect(readFileSync(join(repoPath, 'shared/review.md'), 'utf8')).toBe('merged by hand\n')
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

  it('refuses to stage unresolved markers with a short conflict-marker-size attribute', async () => {
    const { repoPath, git, write } = createConflictingRebaseRepo(tempPaths)
    write('.gitattributes', 'a.txt conflict-marker-size=3\n')
    git('add', '.gitattributes')
    git('commit', '--quiet', '-m', 'short conflict markers')
    expect(() => git('merge', 'main')).toThrow()
    expect(readFileSync(join(repoPath, 'a.txt'), 'utf8')).toContain('<<< HEAD\n')
    await expect(resolveConflict(repoPath, 'a.txt', 'mark_resolved')).rejects.toThrow(
      'a.txt still has conflict markers (lines 1, 5).'
    )
    expect(git('ls-files', '--unmerged', '--', 'a.txt')).not.toBe('')

    write('a.txt', 'resolved\n')
    await resolveConflict(repoPath, 'a.txt', 'mark_resolved')
    expect(git('show', ':a.txt')).toBe('resolved\n')

    await expect(resolveConflict(repoPath, 'b.txt', 'mark_resolved')).rejects.toThrow(
      'b.txt still has conflict markers (lines 1, 5).'
    )
    write('.gitattributes', 'a.txt conflict-marker-size=3\nb.txt conflict-marker-size=invalid\n')
    await expect(resolveConflict(repoPath, 'b.txt', 'mark_resolved')).rejects.toThrow(
      'b.txt still has conflict markers (lines 1, 5).'
    )
    write('b.txt', 'new text >>> without a configured short marker size\n<<< note\n')
    await resolveConflict(repoPath, 'b.txt', 'mark_resolved')
    expect(git('show', ':b.txt')).toBe(
      'new text >>> without a configured short marker size\n<<< note\n'
    )
  })

  it('refuses to stage a resolution with a leftover diff3 ancestor marker', async () => {
    // Why: only <<<<<<< and >>>>>>> were checked, so a kept ||||||| ancestor section was staged.
    const { repoPath, git, write } = createMergeConflicts()
    git('checkout', '--conflict=diff3', '--', 'a.txt')
    const lines = readFileSync(join(repoPath, 'a.txt'), 'utf8').split('\n')
    write('a.txt', `${lines.slice(1, 4).join('\n')}\n`)

    await expect(resolveConflict(repoPath, 'a.txt', 'mark_resolved')).rejects.toThrow(
      'a.txt still has conflict markers (line 2).'
    )
    expect(git('ls-files', '--unmerged', '--', 'a.txt')).not.toBe('')

    write('a.txt', 'resolved\n')
    await resolveConflict(repoPath, 'a.txt', 'mark_resolved')
    expect(git('show', ':a.txt')).toBe('resolved\n')
  })

  it.each([
    { encoding: 'UTF-16', markerSize: 7 },
    { encoding: 'UTF-32LE', markerSize: 7 },
    { encoding: 'UTF-16', markerSize: 3 }
  ])(
    'keeps an unresolved $encoding script with $markerSize-character markers out of the index',
    async ({ encoding, markerSize }) => {
      const { repoPath, git, write } = createConflictingRebaseRepo(tempPaths)
      const script = join(repoPath, 'deploy.ps1')
      const writeScript = (target: string) => {
        const text = `param()\r\n$target = "${target}"\r\n`
        if (encoding === 'UTF-16') {
          writeFileSync(script, `\uFEFF${text}`, 'utf16le')
        } else {
          const bytes = Buffer.alloc(text.length * 4)
          for (let i = 0; i < text.length; i++) {
            bytes.writeUInt32LE(text.charCodeAt(i), i * 4)
          }
          writeFileSync(script, bytes)
        }
      }
      for (const branch of ['main', 'feature']) {
        git('checkout', '--quiet', branch)
        write(
          '.gitattributes',
          `*.ps1 text working-tree-encoding=${encoding} eol=crlf -diff${markerSize === 7 ? '' : ` conflict-marker-size=${markerSize}`}\n`
        )
        writeScript(branch)
        git('add', '.gitattributes', 'deploy.ps1')
        git('commit', '--quiet', '-m', `${branch} script`)
      }
      expect(() => git('merge', 'main')).toThrow()
      expect(git('diff', '--ours', '--text', '--', 'deploy.ps1')).toContain(
        `${'<'.repeat(markerSize)} HEAD`
      )

      await expect(resolveConflict(repoPath, 'deploy.ps1', 'mark_resolved')).rejects.toThrow(
        'deploy.ps1 still has conflict markers (lines 2, 6).'
      )
      expect(git('ls-files', '--unmerged', '--', 'deploy.ps1')).not.toBe('')

      writeScript('fixed')
      await resolveConflict(repoPath, 'deploy.ps1', 'mark_resolved')
      expect(git('show', ':deploy.ps1')).toBe('param()\n$target = "fixed"\n')
    }
  )

  it.each([
    ['UD', 'keep_deletion', [1, 2]],
    ['DD', 'keep_deletion', [1]]
  ] as const)(
    'keeps the work inside a submodule that a %s conflict deletes',
    async (_xy, resolution, stages) => {
      const { repoPath, git } = createMergeConflicts()
      git('reset', '--quiet', '--hard')
      git('init', '--quiet', 'engine')
      writeFileSync(join(repoPath, 'engine', 'work.txt'), 'unsaved\n')
      const oid = git('rev-parse', 'HEAD').toString().trim()
      for (const stage of stages) {
        execFileSync('git', ['update-index', '--index-info'], {
          cwd: repoPath,
          input: `160000 ${oid} ${stage}\tengine\n`
        })
      }

      const entry = (await getStatus(repoPath)).entries.find((e) => e.conflictKind)
      expect(entry && getConflictResolutions(entry)).toContain(resolution)
      await resolveConflict(repoPath, 'engine', resolution)

      expect(readFileSync(join(repoPath, 'engine', 'work.txt'), 'utf8')).toBe('unsaved\n')
      expect(git('ls-files', '--stage', 'engine').toString()).toBe('')
    }
  )
})
