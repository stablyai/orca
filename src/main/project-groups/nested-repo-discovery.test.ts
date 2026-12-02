import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { scanNestedRepos } from './nested-repo-discovery'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function initGitRepo(dir: string): void {
  mkdirSync(dir, { recursive: true })
  execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' })
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('scanNestedRepos', () => {
  it('classifies a non-git subfolder inside a parent git repo as non_git_folder', async () => {
    const parentRepo = makeTempDir('orca-parent-git-')
    initGitRepo(parentRepo)

    const subfolder = join(parentRepo, 'plain-subfolder')
    mkdirSync(subfolder, { recursive: true })

    const result = await scanNestedRepos({ path: subfolder })
    expect(result.selectedPathKind).toBe('non_git_folder')
    expect(result.repos).toEqual([])
  })

  it('discovers nested git repos inside a non-git subfolder of a parent git repo', async () => {
    const parentRepo = makeTempDir('orca-parent-git-')
    initGitRepo(parentRepo)

    const workspaceDir = join(parentRepo, 'multi-repo-folder')
    const repoA = join(workspaceDir, 'repo-a')
    const repoB = join(workspaceDir, 'repo-b')
    initGitRepo(repoA)
    initGitRepo(repoB)

    const result = await scanNestedRepos({ path: workspaceDir })
    expect(result.selectedPathKind).toBe('non_git_folder')
    expect(result.repos.map((r) => r.displayName).sort()).toEqual(['repo-a', 'repo-b'])
  })

  it('still classifies a direct git repository root as git_repo', async () => {
    const repoDir = makeTempDir('orca-direct-git-')
    initGitRepo(repoDir)

    const result = await scanNestedRepos({ path: repoDir })
    expect(result.selectedPathKind).toBe('git_repo')
    expect(result.repos).toEqual([])
  })
})
