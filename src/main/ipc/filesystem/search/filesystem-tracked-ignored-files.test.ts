import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { FileListingCancelledError } from '../../../../shared/file-listing/file-listing-cancellation'
import { listTrackedIgnoredFiles } from './filesystem-tracked-ignored-files'

let root: string

async function git(...args: string[]): Promise<void> {
  await gitExecFileAsync(['-c', 'user.email=t@example.test', '-c', 'user.name=t', ...args], {
    cwd: root
  })
}

const all = (): boolean => true

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'orca-tracked-ignored-')))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('listTrackedIgnoredFiles', () => {
  it('returns nothing for a folder that is not a git repository', async () => {
    await writeFile(join(root, '.gitignore'), '*.log\n')
    await writeFile(join(root, 'a.log'), 'x')

    expect(await listTrackedIgnoredFiles(root, { include: all })).toEqual([])
  })

  it('scopes to the search root when it is a folder inside a repository', async () => {
    await git('init', '--quiet')
    await writeFile(join(root, '.gitignore'), '*.log\n')
    await mkdir(join(root, 'pkg'))
    await writeFile(join(root, 'top.log'), 'x')
    await writeFile(join(root, 'pkg', 'inner.log'), 'x')
    await git('add', '-f', '.gitignore', 'top.log', 'pkg/inner.log')
    await git('commit', '--quiet', '-m', 'init')

    expect(await listTrackedIgnoredFiles(join(root, 'pkg'), { include: all })).toEqual([
      'inner.log'
    ])
  })

  it.skipIf(process.platform === 'win32')(
    'skips tracked symlinks unless symlinks are followed',
    async () => {
      await git('init', '--quiet')
      await writeFile(join(root, '.gitignore'), '*.log\n')
      await writeFile(join(root, 'real.txt'), 'x')
      await symlink('real.txt', join(root, 'link.log'))
      await git('add', '-f', '.gitignore', 'real.txt', 'link.log')
      await git('commit', '--quiet', '-m', 'init')

      expect(await listTrackedIgnoredFiles(root, { include: all })).toEqual([])
      expect(await listTrackedIgnoredFiles(root, { include: all, followSymlinks: true })).toEqual([
        'link.log'
      ])
    }
  )

  it('rejects with a cancellation error when the listing was aborted', async () => {
    await git('init', '--quiet')
    const controller = new AbortController()
    controller.abort(new FileListingCancelledError('superseded'))

    await expect(
      listTrackedIgnoredFiles(root, { include: all, signal: controller.signal })
    ).rejects.toThrow('superseded')
  })
})
