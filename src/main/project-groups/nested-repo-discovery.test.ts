import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parseOriginUrlFromGitConfig, sanitizeGitRemoteUrl } from './nested-repo-remote-url'
import { isPathInsideRootByteExact } from './nested-repo-candidate-inspection'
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
    expect(byPath.get(linkedWorktreeDir)?.gitMetadataUnknown).toBeUndefined()

    expect(byPath.get(webDir)).toMatchObject({
      path: webDir,
      displayName: 'web'
    })
    expect(byPath.get(webDir)?.isLinkedWorktree).toBeUndefined()
    expect(byPath.get(webDir)?.gitMetadataUnknown).toBeUndefined()
  })

  it('withholds origin metadata when a worktree common directory sits outside the scanned root', async () => {
    const outsideDir = mkdtempSync(join(tmpdir(), 'orca-nested-outside-'))
    try {
      const mainRepoDir = join(outsideDir, 'main-repo')
      mkdirSync(mainRepoDir, { recursive: true })
      git(mainRepoDir, ['init', '-q'])
      git(mainRepoDir, ['remote', 'add', 'origin', 'git@github.com:acme/main.git'])
      writeFileSync(join(mainRepoDir, 'README.md'), 'main\n')
      git(mainRepoDir, ['add', 'README.md'])
      git(mainRepoDir, ['commit', '-q', '-m', 'init'])

      const worktreeDir = join(rootDir, 'wt-outside')
      git(mainRepoDir, ['worktree', 'add', '-q', '-b', 'outside-task', worktreeDir])

      const scan = await scanNestedRepos({ path: rootDir })
      const entry = scan.repos.find((repo) => repo.path === worktreeDir)
      expect(entry?.isLinkedWorktree).toBe(true)
      expect(entry?.gitMetadataUnknown).toBeUndefined()
      // Why: the common directory lives in the outside repo; its origin is not this scan's to disclose.
      expect(entry?.gitRemoteIdentity).toBeUndefined()
    } finally {
      rmSync(outsideDir, { recursive: true, force: true })
    }
  })

  it.skipIf(process.platform === 'win32')(
    'withholds origin metadata when a gitdir pointer resolves through a symlink outside the scan root',
    async () => {
      const outsideDir = mkdtempSync(join(tmpdir(), 'orca-nested-outside-'))
      try {
        const outsideGitDir = join(outsideDir, 'outside-git-dir')
        mkdirSync(join(outsideGitDir, 'objects'), { recursive: true })
        mkdirSync(join(outsideGitDir, 'refs'), { recursive: true })
        writeFileSync(join(outsideGitDir, 'HEAD'), 'ref: refs/heads/main\n')
        writeFileSync(
          join(outsideGitDir, 'config'),
          '[remote "origin"]\n\turl = https://github.com/acme/secret.git\n'
        )
        symlinkSync(outsideDir, join(rootDir, 'alias'))

        const repoDir = join(rootDir, 'linked-through-symlink')
        mkdirSync(repoDir, { recursive: true })
        writeFileSync(
          join(repoDir, '.git'),
          `gitdir: ${join(rootDir, 'alias', 'outside-git-dir')}\n`
        )

        const scan = await scanNestedRepos({ path: rootDir })
        const entry = scan.repos.find((candidate) => candidate.path === repoDir)
        expect(entry).toBeDefined()
        expect(entry?.gitMetadataUnknown).toBeUndefined()
        expect(entry?.gitRemoteIdentity).toBeUndefined()
      } finally {
        rmSync(outsideDir, { recursive: true, force: true })
      }
    }
  )

  it('marks gitdir candidates whose common directory cannot be established as unknown', async () => {
    const decoyCommonDir = join(rootDir, 'decoy-common')
    mkdirSync(decoyCommonDir, { recursive: true })

    const pointerGitDir = join(rootDir, 'pointer-gitdir')
    mkdirSync(join(pointerGitDir, 'objects'), { recursive: true })
    mkdirSync(join(pointerGitDir, 'refs'), { recursive: true })
    writeFileSync(join(pointerGitDir, 'HEAD'), 'ref: refs/heads/main\n')
    writeFileSync(join(pointerGitDir, 'commondir'), '../decoy-common\n')
    const invalidCommonRepoDir = join(rootDir, 'invalid-common')
    mkdirSync(invalidCommonRepoDir, { recursive: true })
    writeFileSync(join(invalidCommonRepoDir, '.git'), `gitdir: ${pointerGitDir}\n`)

    const headOnlyGitDir = join(rootDir, 'head-only-gitdir')
    mkdirSync(headOnlyGitDir, { recursive: true })
    writeFileSync(join(headOnlyGitDir, 'HEAD'), 'ref: refs/heads/main\n')
    const incompleteRepoDir = join(rootDir, 'incomplete-gitdir')
    mkdirSync(incompleteRepoDir, { recursive: true })
    writeFileSync(join(incompleteRepoDir, '.git'), `gitdir: ${headOnlyGitDir}\n`)

    const scan = await scanNestedRepos({ path: rootDir })
    const byPath = new Map(scan.repos.map((entry) => [entry.path, entry]))

    for (const dir of [invalidCommonRepoDir, incompleteRepoDir]) {
      expect(byPath.get(dir)?.isLinkedWorktree).toBeUndefined()
      expect(byPath.get(dir)?.gitMetadataUnknown).toBe(true)
      expect(byPath.get(dir)?.gitRemoteIdentity).toBeUndefined()
    }
  })

  it('skips origin enrichment when the scan asks for discovery only', async () => {
    const repoDir = join(rootDir, 'plain-repo')
    mkdirSync(repoDir, { recursive: true })
    git(repoDir, ['init', '-q'])
    git(repoDir, ['remote', 'add', 'origin', 'git@github.com:acme/plain.git'])

    const scan = await scanNestedRepos({ path: rootDir, options: { withRemoteIdentity: false } })
    const entry = scan.repos.find((repo) => repo.path === repoDir)
    expect(entry).toBeDefined()
    expect(entry?.gitRemoteIdentity).toBeUndefined()
  })

  it('strips embedded credentials from HTTPS origin URLs and refuses invalid or oversized git metadata', async () => {
    const tokenRepoDir = join(rootDir, 'token-repo')
    mkdirSync(tokenRepoDir, { recursive: true })
    git(tokenRepoDir, ['init', '-q'])
    git(tokenRepoDir, [
      'remote',
      'add',
      'origin',
      'https://x-access-token:ghp_secret123@github.com/acme/private.git?token=leak#frag'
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

    // Why: the stored URL also carries a query token and fragment; both must be stripped.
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
      expect(byPath.get(symlinkRepoDir)?.gitMetadataUnknown).toBe(true)
    }
  )

  it('marks a .git directory missing objects or refs as unknown metadata', async () => {
    const brokenRepoDir = join(rootDir, 'broken-dotgit')
    mkdirSync(join(brokenRepoDir, '.git'), { recursive: true })
    writeFileSync(join(brokenRepoDir, '.git', 'HEAD'), 'ref: refs/heads/main\n')

    const scan = await scanNestedRepos({ path: rootDir })
    const entry = scan.repos.find((candidate) => candidate.path === brokenRepoDir)
    expect(entry?.isLinkedWorktree).toBeUndefined()
    expect(entry?.gitMetadataUnknown).toBe(true)
    expect(entry?.gitRemoteIdentity).toBeUndefined()
  })

  it('settles at the deadline when candidate metadata inspection stalls', async () => {
    const scan = await scanNestedRepos({
      path: '/scan-root',
      options: { timeoutMs: 500 },
      filesystem: {
        readDirectory: async (dirPath) =>
          dirPath === '/scan-root' ? [{ name: 'repo', isDirectory: true, isSymlink: false }] : [],
        joinPath: (parentPath, childName) => `${parentPath}/${childName}`,
        basename: (filePath) => filePath.split('/').at(-1) ?? filePath,
        hasGitMarker: (dirPath) => dirPath === '/scan-root/repo',
        inspectGitCandidate: () => new Promise(() => {}),
        isSelectedPathGitRepo: () => false
      }
    })
    expect(scan.timedOut).toBe(true)
    expect(scan.durationMs).toBeLessThan(2_000)
    expect(scan.repos).toHaveLength(1)
    expect(scan.repos[0]?.gitMetadataUnknown).toBe(true)
  })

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
    // Why: query/fragment can carry tokens; Git remotes never need them.
    expect(sanitizeGitRemoteUrl('https://github.com/acme/repo.git?token=secret')).toBe(
      'https://github.com/acme/repo.git'
    )
    expect(sanitizeGitRemoteUrl('https://github.com/acme/repo.git#frag')).toBe(
      'https://github.com/acme/repo.git'
    )
    expect(sanitizeGitRemoteUrl('ssh://git@github.com/acme/repo.git?token=secret')).toBe(
      'ssh://git@github.com/acme/repo.git'
    )
    // An SCP path has no query/fragment slot; `?`/`#` there means smuggled secrets, so reject.
    expect(sanitizeGitRemoteUrl('git@github.com:acme/repo.git?token=secret')).toBeNull()
    expect(sanitizeGitRemoteUrl('git@github.com:acme/repo.git#frag')).toBeNull()

    // Git remote names are case-sensitive: an ORIGIN section must not impersonate origin.
    expect(
      parseOriginUrlFromGitConfig(
        '[remote "ORIGIN"]\n\turl = https://github.com/acme/upper.git\n[remote "origin"]\n\turl = https://github.com/acme/lower.git\n'
      )
    ).toBe('https://github.com/acme/lower.git')
  })
})

describe('isPathInsideRootByteExact', () => {
  it('matches Windows drive and UNC boundaries with native separators, byte-exactly', () => {
    expect(isPathInsideRootByteExact('C:\\scan', 'C:\\scan\\repo')).toBe(true)
    expect(isPathInsideRootByteExact('C:\\scan', 'C:\\scan')).toBe(true)
    expect(isPathInsideRootByteExact('C:\\scan', 'C:\\scan2\\repo')).toBe(false)
    expect(isPathInsideRootByteExact('C:\\scan', 'C:\\SCAN\\repo')).toBe(false)
    expect(isPathInsideRootByteExact('C:\\', 'C:\\repo')).toBe(true)
    expect(isPathInsideRootByteExact('\\\\server\\share', '\\\\server\\share\\repo')).toBe(true)
    expect(isPathInsideRootByteExact('\\\\server\\share', '\\\\server\\share2\\repo')).toBe(false)
  })

  it('matches POSIX roots without folding case or Unicode', () => {
    expect(isPathInsideRootByteExact('/scan', '/scan/repo')).toBe(true)
    expect(isPathInsideRootByteExact('/scan', '/scan2/repo')).toBe(false)
    expect(isPathInsideRootByteExact('/', '/repo')).toBe(true)
    expect(isPathInsideRootByteExact('/scan', '/SCAN/repo')).toBe(false)
    expect(isPathInsideRootByteExact('/caf\u00e9', '/cafe\u0301/repo')).toBe(false)
  })
})
