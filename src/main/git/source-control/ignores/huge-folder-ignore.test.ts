import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { appendFolderToGitignore } from './huge-folder-ignore'

// Windows needs elevation to create symlinks.
it.skipIf(process.platform === 'win32')(
  'never appends through a .gitignore symlink that leaves the repository',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'huge-folder-ignore-'))
    onTestFinished(() => rm(root, { recursive: true, force: true }))
    const repo = join(root, 'repo')
    const outside = join(root, 'outside.txt')
    await mkdir(repo)
    await writeFile(outside, 'keep\n')
    await symlink(outside, join(repo, '.gitignore'))

    await expect(appendFolderToGitignore(repo, 'node_modules')).rejects.toThrow('outside')
    expect(await readFile(outside, 'utf8')).toBe('keep\n')

    await rm(join(repo, '.gitignore'))
    await writeFile(join(repo, 'shared.gitignore'), 'dist/\n')
    await symlink('shared.gitignore', join(repo, '.gitignore'))
    expect(await appendFolderToGitignore(repo, 'node_modules')).toBe(true)
    expect(await readFile(join(repo, 'shared.gitignore'), 'utf8')).toBe('dist/\nnode_modules/\n')
  }
)
