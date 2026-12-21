import { afterEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { tmpdir } from 'node:os'
import { appendFolderToGitignore, findKnownHugeFolderPathsToIgnore } from './huge-folder-ignore'

const tempRoots: string[] = []

async function createRepo(gitignore: string): Promise<string> {
  const repo = await mkdtemp(path.join(tmpdir(), 'orca-huge-folder-ignore-'))
  tempRoots.push(repo)
  execFileSync('git', ['init', '-q'], { cwd: repo })
  await mkdir(path.join(repo, 'node_modules'))
  await writeFile(path.join(repo, 'node_modules', 'package.js'), '')
  await writeFile(path.join(repo, '.gitignore'), gitignore)
  return repo
}

function gitStatus(repo: string): string {
  return execFileSync('git', ['status', '--short', '--untracked-files=all'], {
    cwd: repo,
    encoding: 'utf-8'
  })
}

afterEach(async () => {
  await Promise.all(tempRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('appendFolderToGitignore', () => {
  it('adds a final rule when a later negation re-includes the suggested folder', async () => {
    const repo = await createRepo('node_modules/\n!node_modules/\n')
    expect(await findKnownHugeFolderPathsToIgnore(repo)).toEqual(['node_modules'])
    expect(gitStatus(repo)).toContain('node_modules/package.js')

    expect(await appendFolderToGitignore(repo, 'node_modules')).toBe(true)
    expect(await readFile(path.join(repo, '.gitignore'), 'utf-8')).toBe(
      'node_modules/\n!node_modules/\nnode_modules/\n'
    )
    expect(gitStatus(repo)).not.toContain('node_modules')

    expect(await appendFolderToGitignore(repo, 'node_modules')).toBe(false)
    expect(await readFile(path.join(repo, '.gitignore'), 'utf-8')).toBe(
      'node_modules/\n!node_modules/\nnode_modules/\n'
    )
  })
})
