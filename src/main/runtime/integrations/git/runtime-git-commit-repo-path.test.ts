import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeGitCommandHost } from './runtime-git-command-target'
import { RuntimeGitSyncCommands } from './runtime-git-sync-commands'
import { RuntimeGitGenerationCommands } from './runtime-git-generation-commands'

// TC-020 of plan DP-20261208-02: the commit and the commit-message generation address the
// repository `repoPath` names, so a workspace holding an independent nested checkout commits
// inside it; the commit goes through the write entry, the generation through the read helper.

const execFileAsync = promisify(execFile)
const tempRoots: string[] = []
// The generation reads staged changes through this module; the test records the path it was given
// and answers "nothing staged", so no agent is ever spawned.
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the array records the paths the mocked module received, all strings.
const stagedContext = vi.hoisted(() => ({ calls: [] as string[] }))
vi.mock('../../../git/source-control/mutations/staged-commit-context', () => ({
  getStagedCommitContext: vi.fn(async (worktreePath: string) => {
    stagedContext.calls.push(worktreePath)
    return null
  })
}))

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd })
  return stdout
}

async function initRepository(path: string): Promise<void> {
  await git(path, 'init', '--quiet')
  await git(path, 'config', 'user.name', 'Orca Test')
  await git(path, 'config', 'user.email', 'orca-test@example.com')
  await git(path, 'config', 'commit.gpgsign', 'false')
}

async function commitAll(path: string, message: string): Promise<void> {
  await git(path, 'add', '--all')
  await git(path, 'commit', '--quiet', '-m', message)
}

/** A worktree root with a committed file and a committed nested repository below `sub`. */
async function createWorkspace(): Promise<{
  worktreePath: string
  subPath: string
  sync: RuntimeGitSyncCommands
  generation: RuntimeGitGenerationCommands
}> {
  const worktreePath = await mkdtemp(join(tmpdir(), 'orca-runtime-git-commit-'))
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
  return {
    worktreePath,
    subPath,
    sync: new RuntimeGitSyncCommands(host),
    generation: new RuntimeGitGenerationCommands(host)
  }
}

beforeEach(() => {
  tempRoots.length = 0
  stagedContext.calls.length = 0
})

afterEach(async () => {
  await Promise.all(tempRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('runtime Git commit with repoPath', () => {
  it('TC-020-1 commits inside the repository repoPath names', async () => {
    const { worktreePath, subPath, sync } = await createWorkspace()
    await writeFile(join(subPath, 'tracked.txt'), 'sub v2\n')
    await git(subPath, 'add', 'tracked.txt')

    await expect(sync.commitRuntimeGit('id:ws-1', 'sub change', 'sub')).resolves.toMatchObject({
      success: true,
      sha: expect.stringMatching(/^[0-9a-f]{40,64}$/)
    })
    await expect(git(subPath, 'log', '-1', '--pretty=%s')).resolves.toBe('sub change\n')
    await expect(git(worktreePath, 'log', '-1', '--pretty=%s')).resolves.toBe('root\n')
  })

  it('never attributes a later HEAD to the commit it created', async () => {
    const { subPath, sync } = await createWorkspace()
    const prior = await git(subPath, 'rev-parse', 'HEAD')
    await git(subPath, 'config', 'core.hooksPath', '.git/hooks')
    await mkdir(join(subPath, '.git', 'hooks'), { recursive: true })
    await writeFile(
      join(subPath, '.git', 'hooks', 'post-commit'),
      '#!/bin/sh\ngit update-ref refs/test/created HEAD && git update-ref HEAD HEAD^\n',
      { mode: 0o755 }
    )
    await writeFile(join(subPath, 'tracked.txt'), 'sub v2\n')
    await git(subPath, 'add', 'tracked.txt')

    const answer = await sync.commitRuntimeGit('id:ws-1', 'sub change', 'sub')
    const created = (await git(subPath, 'rev-parse', 'refs/test/created')).trim()
    expect(created).not.toBe(prior.trim())
    await expect(git(subPath, 'rev-parse', 'HEAD')).resolves.toBe(prior)
    expect(answer.success).toBe(true)
    expect([created, undefined]).toContain(answer.sha)
  })

  it.each([undefined, '.'])(
    'TC-020-2 commits in the worktree root for repoPath %s',
    async (repoPath) => {
      const { worktreePath, subPath, sync } = await createWorkspace()
      await writeFile(join(worktreePath, 'root.txt'), 'root v2\n')
      await git(worktreePath, 'add', 'root.txt')

      await expect(
        sync.commitRuntimeGit('id:ws-1', 'root change', repoPath)
      ).resolves.toMatchObject({
        success: true,
        sha: expect.stringMatching(/^[0-9a-f]{40,64}$/)
      })
      await expect(git(worktreePath, 'log', '-1', '--pretty=%s')).resolves.toBe('root change\n')
      await expect(git(subPath, 'log', '-1', '--pretty=%s')).resolves.toBe('sub\n')
    }
  )

  it('TC-020-3 refuses a repository path outside the worktree before committing', async () => {
    const { worktreePath, subPath, sync } = await createWorkspace()
    await writeFile(join(subPath, 'tracked.txt'), 'sub v2\n')
    await git(subPath, 'add', 'tracked.txt')

    await expect(sync.commitRuntimeGit('id:ws-1', 'sub change', '../x')).rejects.toThrow(
      'invalid_repo_path'
    )
    await expect(git(subPath, 'log', '-1', '--pretty=%s')).resolves.toBe('sub\n')
    await expect(git(worktreePath, 'log', '-1', '--pretty=%s')).resolves.toBe('root\n')
  })

  const symlinkIt = process.platform === 'win32' ? it.skip : it
  symlinkIt(
    'TC-020-3 refuses a repository path that only reaches outside the worktree through a symlink',
    async () => {
      // Windows needs Developer Mode or the symlink privilege to create a directory link. Skip there
      // rather than fail with EPERM before the containment check this test exists to prove runs.
      const { worktreePath, sync } = await createWorkspace()
      // An independent checkout outside the workspace, reachable from inside it only through a link.
      const outside = await mkdtemp(join(tmpdir(), 'orca-runtime-commit-outside-'))
      tempRoots.push(outside)
      await writeFile(join(outside, 'tracked.txt'), 'outside v1\n')
      await initRepository(outside)
      await commitAll(outside, 'outside')
      await writeFile(join(outside, 'tracked.txt'), 'outside v2\n')
      await git(outside, 'add', 'tracked.txt')
      await symlink(outside, join(worktreePath, 'link'))

      await expect(sync.commitRuntimeGit('id:ws-1', 'outside change', 'link')).rejects.toThrow(
        'invalid_repo_path'
      )
      await expect(git(outside, 'log', '-1', '--pretty=%s')).resolves.toBe('outside\n')
    }
  )
})

describe('runtime commit message generation with repoPath', () => {
  // A resolved agent choice skips settings resolution; the mocked staged-context read answers
  // "nothing staged" before any agent could start.
  const resolvedAgent = {
    sourceControlAiResolvedParams: { agentId: 'codex' as const, model: 'gpt-5' }
  }

  it('TC-020-1 reads the staged changes of the repository repoPath names', async () => {
    const { worktreePath, generation } = await createWorkspace()

    await expect(
      generation.generateRuntimeCommitMessage('id:ws-1', resolvedAgent, 'sub')
    ).resolves.toMatchObject({ success: false, error: 'No staged changes to summarize.' })
    expect(stagedContext.calls).toEqual([await realpath(join(worktreePath, 'sub'))])
  })

  it('TC-020-2 reads the worktree root when repoPath is absent', async () => {
    const { worktreePath, generation } = await createWorkspace()

    await expect(
      generation.generateRuntimeCommitMessage('id:ws-1', resolvedAgent)
    ).resolves.toMatchObject({ success: false, error: 'No staged changes to summarize.' })
    expect(stagedContext.calls).toEqual([worktreePath])
  })

  it('TC-020-3 refuses a repository path outside the worktree before reading anything', async () => {
    const { generation } = await createWorkspace()

    await expect(
      generation.generateRuntimeCommitMessage('id:ws-1', resolvedAgent, '../x')
    ).rejects.toThrow('invalid_repo_path')
    expect(stagedContext.calls).toEqual([])
  })
})
