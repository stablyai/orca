import { execFile, execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeGitCommandHost, RuntimeGitTarget } from './runtime-git-command-target'
import { RuntimeGitStagingCommands } from './runtime-git-staging-commands'

// TC-009 of plan DP-20261208-01: the bulk writes address the repository `repoPath` names, so a
// workspace holding an independent nested checkout can stage, unstage and discard inside it
// through the same runtime route as the worktree root.

const execFileAsync = promisify(execFile)
const tempRoots: string[] = []

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd })
  return stdout
}

async function initRepository(path: string): Promise<void> {
  await git(path, 'init', '--quiet')
  await git(path, 'config', 'user.name', 'Orca Test')
  await git(path, 'config', 'user.email', 'orca-test@example.com')
  await git(path, 'config', 'commit.gpgsign', 'false')
  // A developer-level autocrlf would restore CRLF and fail the LF assertions below.
  await git(path, 'config', 'core.autocrlf', 'false')
}

async function commitAll(path: string, message: string): Promise<void> {
  await git(path, 'add', '--all')
  await git(path, 'commit', '--quiet', '-m', message)
}

/** A worktree root with a committed file and a committed nested repository below `sub`. */
async function createWorkspace(): Promise<{
  worktreePath: string
  subPath: string
  commands: RuntimeGitStagingCommands
}> {
  const worktreePath = await mkdtemp(join(tmpdir(), 'orca-runtime-git-staging-'))
  tempRoots.push(worktreePath)
  const subPath = join(worktreePath, 'sub')
  await mkdir(subPath)
  await writeFile(join(worktreePath, 'root.txt'), 'root v1\n')
  await writeFile(join(subPath, 'tracked.txt'), 'sub v1\n')
  await initRepository(worktreePath)
  await commitAll(worktreePath, 'root')
  await initRepository(subPath)
  await commitAll(subPath, 'sub')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the commands read only resolveRuntimeGitTarget; getRuntimeSettings satisfies the host contract.
  const host = {
    resolveRuntimeGitTarget: async () => ({
      worktree: { path: worktreePath },
      executionHostId: 'local'
    }),
    getRuntimeSettings: () => ({})
  } as unknown as RuntimeGitCommandHost
  return { worktreePath, subPath, commands: new RuntimeGitStagingCommands(host) }
}

describe('runtime Git bulk writes with repoPath', () => {
  beforeEach(() => {
    tempRoots.length = 0
  })

  afterEach(async () => {
    await Promise.all(tempRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
  })

  it('TC-009-1 stages, unstages and discards inside the repository repoPath names', async () => {
    const { subPath, commands } = await createWorkspace()
    await writeFile(join(subPath, 'tracked.txt'), 'sub v2\n')

    await commands.bulkStageRuntimeGitPaths('id:ws-1', ['tracked.txt'], undefined, 'sub')
    await expect(git(subPath, 'status', '--porcelain')).resolves.toBe('M  tracked.txt\n')

    await commands.bulkUnstageRuntimeGitPaths('id:ws-1', ['tracked.txt'], 'sub')
    await expect(git(subPath, 'status', '--porcelain')).resolves.toBe(' M tracked.txt\n')

    await commands.bulkDiscardRuntimeGitPaths('id:ws-1', ['tracked.txt'], undefined, 'sub')
    await expect(git(subPath, 'status', '--porcelain')).resolves.toBe('')
    await expect(readFile(join(subPath, 'tracked.txt'), 'utf8')).resolves.toBe('sub v1\n')
  })

  it('TC-009-1 keeps a scoped stage inside the repository repoPath names', async () => {
    const { subPath, commands } = await createWorkspace()
    await writeFile(join(subPath, 'tracked.txt'), 'sub v2\n')

    await expect(
      commands.bulkStageRuntimeGitPaths('id:ws-1', [], 'tracked', 'sub')
    ).resolves.toEqual({ ok: true, stagedScope: 'tracked' })
    await expect(git(subPath, 'status', '--porcelain')).resolves.toBe('M  tracked.txt\n')
  })

  it.each([undefined, '.'])(
    'TC-009-2 applies to the worktree root for repoPath %s',
    async (repoPath) => {
      const { worktreePath, subPath, commands } = await createWorkspace()
      await writeFile(join(worktreePath, 'root.txt'), 'root v2\n')

      await commands.bulkStageRuntimeGitPaths('id:ws-1', ['root.txt'], undefined, repoPath)
      await expect(git(worktreePath, 'status', '--porcelain')).resolves.toContain('M  root.txt\n')

      await commands.bulkUnstageRuntimeGitPaths('id:ws-1', ['root.txt'], repoPath)
      await expect(git(worktreePath, 'status', '--porcelain')).resolves.toContain(' M root.txt\n')

      await commands.bulkDiscardRuntimeGitPaths('id:ws-1', ['root.txt'], undefined, repoPath)
      await expect(git(worktreePath, 'status', '--porcelain')).resolves.not.toContain('root.txt')
      await expect(readFile(join(worktreePath, 'root.txt'), 'utf8')).resolves.toBe('root v1\n')
      await expect(git(subPath, 'status', '--porcelain')).resolves.toBe('')
    }
  )

  it('TC-009-3 refuses a repository path outside the worktree before writing', async () => {
    const { subPath, commands } = await createWorkspace()
    await writeFile(join(subPath, 'tracked.txt'), 'sub v2\n')

    for (const run of [
      () => commands.bulkStageRuntimeGitPaths('id:ws-1', ['tracked.txt'], undefined, '../x'),
      () => commands.bulkUnstageRuntimeGitPaths('id:ws-1', ['tracked.txt'], '../x'),
      () => commands.bulkDiscardRuntimeGitPaths('id:ws-1', ['tracked.txt'], undefined, '../x')
    ]) {
      await expect(run()).rejects.toThrow('invalid_repo_path')
    }
    await expect(git(subPath, 'status', '--porcelain')).resolves.toBe(' M tracked.txt\n')
  })

  it('TC-009-5 waits for a concurrent index lock instead of failing the write', async () => {
    const { worktreePath, commands } = await createWorkspace()
    await writeFile(join(worktreePath, 'root.txt'), 'root v2\n')
    // A concurrent read (Orca's own status refresh) holds the index briefly; the write must wait
    // for it rather than surface Git's "index.lock: File exists" to the user.
    const lockPath = join(worktreePath, '.git', 'index.lock')
    await writeFile(lockPath, '')
    const release = setTimeout(() => {
      void rm(lockPath, { force: true })
    }, 150)
    try {
      await commands.bulkStageRuntimeGitPaths('id:ws-1', ['root.txt'])
    } finally {
      clearTimeout(release)
      await rm(lockPath, { force: true })
    }
    await expect(git(worktreePath, 'status', '--porcelain')).resolves.toBe('M  root.txt\n')
  })

  it('TC-009-6 waits for a concurrent index lock on a scoped stage of a nested repository', async () => {
    const { subPath, commands } = await createWorkspace()
    await writeFile(join(subPath, 'tracked.txt'), 'sub v2\n')
    const lockPath = join(subPath, '.git', 'index.lock')
    await writeFile(lockPath, '')
    const release = setTimeout(() => {
      void rm(lockPath, { force: true })
    }, 150)
    try {
      await commands.bulkStageRuntimeGitPaths('id:ws-1', [], 'tracked', 'sub')
    } finally {
      clearTimeout(release)
      await rm(lockPath, { force: true })
    }
    await expect(git(subPath, 'status', '--porcelain')).resolves.toBe('M  tracked.txt\n')
  })

  // Windows needs Developer Mode or the symlink privilege to create a directory link. Skip there
  // rather than fail with EPERM before the containment check this test exists to prove runs.
  const symlinkIt = process.platform === 'win32' ? it.skip : it
  symlinkIt(
    'TC-009-4 refuses a repository path that only reaches outside the worktree through a symlink',
    async () => {
      const { worktreePath, commands } = await createWorkspace()
      // An independent checkout outside the workspace, reachable from inside it only through a link.
      const outside = await mkdtemp(join(tmpdir(), 'orca-outside-repo-'))
      tempRoots.push(outside)
      await writeFile(join(outside, 'tracked.txt'), 'outside v1\n')
      await initRepository(outside)
      await commitAll(outside, 'outside')
      await writeFile(join(outside, 'tracked.txt'), 'outside v2\n')
      await symlink(outside, join(worktreePath, 'link'))

      for (const run of [
        () => commands.bulkStageRuntimeGitPaths('id:ws-1', ['tracked.txt'], undefined, 'link'),
        () => commands.bulkUnstageRuntimeGitPaths('id:ws-1', ['tracked.txt'], 'link'),
        () => commands.bulkDiscardRuntimeGitPaths('id:ws-1', ['tracked.txt'], undefined, 'link')
      ]) {
        await expect(run()).rejects.toThrow('invalid_repo_path')
      }
      // Nothing outside the workspace was written: its own change is still there.
      await expect(git(outside, 'status', '--porcelain')).resolves.toBe(' M tracked.txt\n')
    }
  )
})

describe.skipIf(process.platform === 'win32')('RuntimeGitStagingCommands (real Git)', () => {
  let repo: string

  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' })
  const read = (file: string) => readFileSync(join(repo, file), 'utf8')

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), 'orca-runtime-staging-'))
    vi.stubEnv('GIT_CONFIG_GLOBAL', join(repo, 'no-global'))
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
    git('init', '-q')
    mkdirSync(join(repo, 'a'))
    for (const file of ['a\\b.txt', 'a/b.txt']) {
      writeFileSync(join(repo, file), 'committed\n')
    }
    git('add', '.')
    git('-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'init')
    for (const file of ['a\\b.txt', 'a/b.txt']) {
      writeFileSync(join(repo, file), 'edited\n')
    }
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(repo, { recursive: true, force: true })
  })

  function commands(): RuntimeGitStagingCommands {
    const info = { path: repo, head: '', branch: 'main', isBare: false, isMainWorktree: true }
    const worktree: RuntimeGitTarget['worktree'] = {
      ...info,
      git: info,
      id: 'wt-1',
      repoId: 'repo-1',
      displayName: 'repo',
      comment: '',
      linkedIssue: null,
      linkedPR: null,
      linkedLinearIssue: null,
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 0
    }
    return new RuntimeGitStagingCommands({
      resolveRuntimeGitTarget: async () => ({ worktree, executionHostId: 'local' }),
      getRuntimeSettings: () => {
        throw new Error('not used')
      }
    })
  }

  it('stages and discards a\\b.txt without touching a/b.txt', async () => {
    await commands().stageRuntimeGitPath('wt-1', 'a\\b.txt')
    expect(git('diff', '--cached', '--name-only', '-z')).toBe('a\\b.txt\0')

    git('reset', '-q')
    await commands().discardRuntimeGitPath('wt-1', 'a\\b.txt')
    expect([read('a\\b.txt'), read('a/b.txt')]).toEqual(['committed\n', 'edited\n'])
  })
})
