import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as RuntimeGitCommandTargetModule from './runtime-git-command-target'
import type { RuntimeGitCommandHost } from './runtime-git-command-target'
import { RuntimeGitStatusCommands } from './runtime-git-status-commands'

// TC-007-2/3 of plan DP-20261201-01: `git.remotes` reads the worktree or the repository a
// workspace-relative path names, refuses a path outside it, and lets an unreadable repository fail
// rather than answering with an empty list.

const provider = vi.hoisted(() => ({
  listRemoteUrls: vi.fn<(worktreePath: string) => Promise<{ name: string; url: string }[]>>()
}))

vi.mock('./runtime-git-command-target', async (importOriginal) => {
  const actual = await importOriginal<typeof RuntimeGitCommandTargetModule>()
  return {
    ...actual,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the commands under test only call listRemoteUrls on this stub provider.
    requireRuntimeGitProvider: (() =>
      provider) as unknown as typeof actual.requireRuntimeGitProvider
  }
})

// Repository containment runs on real paths, so the worktree is a real directory.
let worktreePath = ''
let nestedRepoPath = ''

beforeAll(async () => {
  worktreePath = await mkdtemp(join(tmpdir(), 'orca-runtime-git-remotes-ws-'))
  // The named directory must be a repository root, not a plain subdirectory of the worktree.
  await mkdir(join(worktreePath, 'pkg', 'sub', '.git', 'objects'), { recursive: true })
  await mkdir(join(worktreePath, 'pkg', 'sub', '.git', 'refs'), { recursive: true })
  await writeFile(join(worktreePath, 'pkg', 'sub', '.git', 'HEAD'), 'ref: refs/heads/main\n')
  nestedRepoPath = await realpath(join(worktreePath, 'pkg', 'sub'))
})

afterAll(async () => {
  await rm(worktreePath, { recursive: true, force: true })
})

function createCommands() {
  const resolveRuntimeGitTarget = vi.fn(async () => ({
    worktree: { path: worktreePath },
    executionHostId: 'local'
  }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the command reads only resolveRuntimeGitTarget; getRuntimeSettings satisfies the host contract.
  const host = {
    resolveRuntimeGitTarget,
    getRuntimeSettings: () => ({})
  } as unknown as RuntimeGitCommandHost
  return { resolveRuntimeGitTarget, commands: new RuntimeGitStatusCommands(host) }
}

beforeEach(() => {
  provider.listRemoteUrls.mockReset()
})

describe('getRuntimeGitRemotes', () => {
  it('TC-007-2 reads the repository a workspace-relative path names', async () => {
    const remotes = [{ name: 'origin', url: 'git@github.com:org/repo.git' }]
    provider.listRemoteUrls.mockResolvedValue(remotes)
    const { resolveRuntimeGitTarget, commands } = createCommands()

    await expect(commands.getRuntimeGitRemotes('id:ws-1', 'pkg/sub')).resolves.toEqual(remotes)
    expect(resolveRuntimeGitTarget).toHaveBeenCalledWith('id:ws-1')
    expect(provider.listRemoteUrls).toHaveBeenCalledWith(nestedRepoPath)
  })

  it('TC-007-2 reads the worktree itself when no repository is named', async () => {
    provider.listRemoteUrls.mockResolvedValue([])
    const { commands } = createCommands()

    await expect(commands.getRuntimeGitRemotes('id:ws-1')).resolves.toEqual([])
    expect(provider.listRemoteUrls).toHaveBeenCalledWith(worktreePath)
  })

  it('TC-007-3 refuses a repository path outside the worktree without reading Git', async () => {
    const { commands } = createCommands()

    await expect(commands.getRuntimeGitRemotes('id:ws-1', '../outside')).rejects.toThrow(
      'invalid_repo_path'
    )
    expect(provider.listRemoteUrls).not.toHaveBeenCalled()
  })

  it('TC-007-3 lets an unreadable repository fail instead of answering with an empty list', async () => {
    provider.listRemoteUrls.mockRejectedValue(new Error('failed to list git remotes'))
    const { commands } = createCommands()

    await expect(commands.getRuntimeGitRemotes('id:ws-1')).rejects.toThrow(
      'failed to list git remotes'
    )
  })
})
