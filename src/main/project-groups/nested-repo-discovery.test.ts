import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  parseOriginUrlFromGitConfig,
  sanitizeGitRemoteUrl
} from './nested-repo-candidate-inspection'
import { scanNestedRepos } from './nested-repo-discovery'

function git(cwd: string, args: string[]): void {
  execFileSync('git', args, {
    cwd,
    stdio: 'pipe',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com'
    }
  })
}

describe('scanNestedRepos candidate classification', () => {
  let rootDir: string

  beforeEach(() => {
    rootDir = mkdtempSync(join(tmpdir(), 'orca-nested-scan-'))
  })

  afterEach(() => {
    rmSync(rootDir, { recursive: true, force: true })
  })

  it('distinguishes linked worktrees from independent repos and extracts origin identity', async () => {
    const apiDir = join(rootDir, 'api')
    mkdirSync(apiDir, { recursive: true })
    git(apiDir, ['init', '-q'])
    git(apiDir, ['remote', 'add', 'origin', 'git@github.com:acme/api.git'])
    writeFileSync(join(apiDir, 'README.md'), 'api\n')
    git(apiDir, ['add', 'README.md'])
    git(apiDir, ['commit', '-q', '-m', 'init'])

    const linkedWorktreeDir = join(rootDir, 'worktrees', 'api-task-1')
    mkdirSync(join(rootDir, 'worktrees'), { recursive: true })
    git(apiDir, ['worktree', 'add', '-q', '-b', 'task-1', linkedWorktreeDir])

    // Submodule-style `.git` file pointing at a standalone gitdir (no `commondir`) is not a linked worktree.
    const submoduleGitDir = join(rootDir, '.hidden-modules', 'web')
    mkdirSync(submoduleGitDir, { recursive: true })
    git(submoduleGitDir, ['init', '--bare', '-q'])
    const webDir = join(rootDir, 'web')
    mkdirSync(webDir, { recursive: true })
    writeFileSync(join(webDir, '.git'), `gitdir: ${submoduleGitDir}\n`)

    const scan = await scanNestedRepos({ path: rootDir })
    expect(scan.selectedPathKind).toBe('non_git_folder')

    const byPath = new Map(scan.repos.map((entry) => [entry.path, entry]))

    expect(byPath.get(apiDir)).toMatchObject({
      path: apiDir,
      displayName: 'api',
      gitRemoteIdentity: {
        canonicalKey: 'github.com/acme/api',
        remoteName: 'origin',
        remoteUrl: 'git@github.com:acme/api.git'
      }
    })
    expect(byPath.get(apiDir)?.isLinkedWorktree).toBeUndefined()

    expect(byPath.get(linkedWorktreeDir)).toMatchObject({
      path: linkedWorktreeDir,
      displayName: 'api-task-1',
      isLinkedWorktree: true,
      gitRemoteIdentity: {
        canonicalKey: 'github.com/acme/api',
        remoteName: 'origin',
        remoteUrl: 'git@github.com:acme/api.git'
      }
    })

    expect(byPath.get(webDir)).toMatchObject({
      path: webDir,
      displayName: 'web'
    })
    expect(byPath.get(webDir)?.isLinkedWorktree).toBeUndefined()
  })

  it('strips embedded credentials from HTTPS origin URLs and refuses invalid or oversized git metadata', async () => {
    const tokenRepoDir = join(rootDir, 'token-repo')
    mkdirSync(tokenRepoDir, { recursive: true })
    git(tokenRepoDir, ['init', '-q'])
    git(tokenRepoDir, [
      'remote',
      'add',
      'origin',
      'https://x-access-token:ghp_secret123@github.com/acme/private.git'
    ])

    const decoyDir = join(rootDir, 'decoy-dir')
    mkdirSync(decoyDir, { recursive: true })
    writeFileSync(
      join(decoyDir, 'config'),
      '[remote "origin"]\n\turl = https://github.com/acme/decoy.git\n'
    )
    const bogusRepoDir = join(rootDir, 'bogus-gitdir')
    mkdirSync(bogusRepoDir, { recursive: true })
    writeFileSync(join(bogusRepoDir, '.git'), `gitdir: ${decoyDir}\n`)

    const oversizedRepoDir = join(rootDir, 'oversized-config')
    mkdirSync(oversizedRepoDir, { recursive: true })
    git(oversizedRepoDir, ['init', '-q'])
    writeFileSync(
      join(oversizedRepoDir, '.git', 'config'),
      `[remote "origin"]\n\turl = https://github.com/acme/huge.git\n# ${'a'.repeat(140_000)}\n`
    )

    const scan = await scanNestedRepos({ path: rootDir })
    const byPath = new Map(scan.repos.map((entry) => [entry.path, entry]))

    expect(byPath.get(tokenRepoDir)?.gitRemoteIdentity).toEqual({
      canonicalKey: 'github.com/acme/private',
      remoteName: 'origin',
      remoteUrl: 'https://github.com/acme/private.git'
    })
    expect(byPath.get(bogusRepoDir)?.isLinkedWorktree).toBeUndefined()
    expect(byPath.get(bogusRepoDir)?.gitMetadataUnknown).toBe(true)
    expect(byPath.get(bogusRepoDir)?.gitRemoteIdentity).toBeUndefined()
    expect(byPath.get(oversizedRepoDir)?.gitRemoteIdentity).toBeUndefined()
  })

  it.skipIf(process.platform === 'win32')(
    'does not follow a symlinked .git marker into another repo credentials',
    async () => {
      const tokenRepoDir = join(rootDir, 'token-repo')
      mkdirSync(tokenRepoDir, { recursive: true })
      git(tokenRepoDir, ['init', '-q'])
      git(tokenRepoDir, [
        'remote',
        'add',
        'origin',
        'https://x-access-token:ghp_secret123@github.com/acme/private.git'
      ])

      const symlinkRepoDir = join(rootDir, 'symlink-dotgit')
      mkdirSync(symlinkRepoDir, { recursive: true })
      symlinkSync(join(tokenRepoDir, '.git'), join(symlinkRepoDir, '.git'))

      const scan = await scanNestedRepos({ path: rootDir })
      const byPath = new Map(scan.repos.map((entry) => [entry.path, entry]))

      expect(byPath.get(symlinkRepoDir)?.gitRemoteIdentity).toBeUndefined()
    }
  )

  it('parses git config values according to Git quoting and comment rules and sanitizes credentials', () => {
    expect(
      parseOriginUrlFromGitConfig(
        '[remote "origin"]\n\turl = https://github.com/"acme"/api.git # inline comment\n'
      )
    ).toBe('https://github.com/acme/api.git')

    expect(
      parseOriginUrlFromGitConfig(
        '[remote "origin"]\n\turl = https://example.com/o\'reilly/repo.git ; trailing\n'
      )
    ).toBe("https://example.com/o'reilly/repo.git")

    expect(
      parseOriginUrlFromGitConfig('[remote "origin"]\n\turl = "https://github.com/acme/unclosed\n')
    ).toBeNull()

    expect(sanitizeGitRemoteUrl('https://ghp_token@github.com/acme/repo.git')).toBe(
      'https://github.com/acme/repo.git'
    )
    expect(sanitizeGitRemoteUrl('ssh://git:secret@github.com/acme/repo.git')).toBe(
      'ssh://git@github.com/acme/repo.git'
    )
    expect(sanitizeGitRemoteUrl('git@github.com:acme/repo.git')).toBe(
      'git@github.com:acme/repo.git'
    )

    // Git remote names are case-sensitive: an ORIGIN section must not impersonate origin.
    expect(
      parseOriginUrlFromGitConfig(
        '[remote "ORIGIN"]\n\turl = https://github.com/acme/upper.git\n[remote "origin"]\n\turl = https://github.com/acme/lower.git\n'
      )
    ).toBe('https://github.com/acme/lower.git')
  })
})
