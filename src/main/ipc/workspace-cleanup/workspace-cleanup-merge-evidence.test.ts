import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import { createWorkspaceCleanupRepoRefs } from './workspace-cleanup-merge-evidence'

const tempDirs: string[] = []

function git(cwd: string, args: string[]): string {
  const {
    GIT_DIR: _,
    GIT_WORK_TREE: _w,
    GIT_INDEX_FILE: _i,
    GIT_COMMON_DIR: _c,
    ...base
  } = process.env
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...base,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com'
    },
    stdio: 'pipe'
  }).trim()
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('createWorkspaceCleanupRepoRefs', () => {
  it('resolves non-origin defaultBaseRef from gitRemoteIdentity.remoteName before local main', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-cleanup-remote-')))
    tempDirs.push(root)
    const bare = join(root, 'gitea.git')
    const repoPath = join(root, 'repo')
    git(root, ['init', '--bare', bare])
    git(root, ['init', '-b', 'main', repoPath])
    writeFileSync(join(repoPath, 'README.md'), 'init\n')
    git(repoPath, ['add', 'README.md'])
    git(repoPath, ['commit', '-m', 'init'])
    git(repoPath, ['remote', 'add', 'gitea', bare])
    git(repoPath, ['push', 'gitea', 'main'])

    const repo: Repo = {
      id: 'repo-gitea',
      path: repoPath,
      displayName: 'stock',
      badgeColor: '#737373',
      addedAt: 0,
      gitRemoteIdentity: {
        canonicalKey: 'gitea.example.invalid/org/stock',
        remoteName: 'gitea',
        remoteUrl: bare
      }
    }

    const refs = createWorkspaceCleanupRepoRefs(repo)
    await expect(refs.defaultBaseRef()).resolves.toBe('gitea/main')
  })
})
