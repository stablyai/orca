import { mkdtemp, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { removeTempDirs } from '../../../../shared/testing/remove-temp-dirs.test-support'
import * as gitRunner from '../../../git/command-runner/git-exec-file'
import { addWorktree } from '../../../git/worktrees/creation/worktree-add'
import type { WorktreeCreateTimingRecorder } from '../../../workspaces/creation/worktree-create-timing'
import { resolveRuntimeLocalWorktreeCreateBase } from './runtime-local-worktree-create-base'

// Perf contract: a local base is probed once before naming and that verified ref/OID is reused by `worktree add`.

const roots: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  await removeTempDirs(roots.splice(0))
})

async function git(cwd: string, ...argv: string[]): Promise<string> {
  return (await gitRunner.gitExecFileAsync(argv, { cwd })).stdout.trim()
}

async function createRepo(): Promise<{ root: string; repoPath: string; topicOid: string }> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-local-base-probes-')))
  roots.push(root)
  const repoPath = join(root, 'repo')
  await git(root, 'init', '--quiet', repoPath)
  await git(repoPath, 'symbolic-ref', 'HEAD', 'refs/heads/main')
  await git(repoPath, 'config', 'user.name', 'Probe Test')
  await git(repoPath, 'config', 'user.email', 'test@example.com')
  await git(repoPath, 'config', 'core.hooksPath', join(root, 'no-hooks'))
  await git(repoPath, 'commit', '--quiet', '--allow-empty', '-m', 'base')
  await git(repoPath, 'branch', 'feature/topic')
  await git(repoPath, 'commit', '--quiet', '--allow-empty', '-m', 'main only')
  return { root, repoPath, topicOid: await git(repoPath, 'rev-parse', 'feature/topic') }
}

function countBaseProbes(): () => number {
  const original = gitRunner.gitExecFileAsync
  let probes = 0
  vi.spyOn(gitRunner, 'gitExecFileAsync').mockImplementation(async (args, options) => {
    const [command] = args
    if (
      command === 'for-each-ref' ||
      command === 'symbolic-ref' ||
      (command === 'rev-parse' && args.some((arg) => arg.endsWith('^{commit}')))
    ) {
      probes += 1
    }
    return original(args, options)
  })
  return () => probes
}

const timing = {
  time: (_stage: string, run: () => Promise<unknown>) => run()
} as unknown as WorktreeCreateTimingRecorder

async function createFromLocalBase(repoPath: string, worktreePath: string, baseBranch: string) {
  const base = await resolveRuntimeLocalWorktreeCreateBase({
    repoPath,
    baseBranch,
    localWorktreeGitOptions: {},
    allowLocalBaseFallback: false,
    resolveRemoteTrackingBase: async () => null,
    hasRemoteTrackingRef: async () => false,
    refreshRemoteTrackingBase: async () => ({ ok: true }) as never,
    timing
  })
  expect(base.deferredRefresh).toBeNull()
  await addWorktree(repoPath, worktreePath, 'created', base.baseBranch, false, false, {
    verifiedBase: base.verifiedBase
  })
}

it('probes a qualified local head once across availability and add', async () => {
  const { root, repoPath } = await createRepo()
  const probes = countBaseProbes()
  const worktreePath = join(root, 'qualified')

  await createFromLocalBase(repoPath, worktreePath, 'refs/heads/main')

  expect(probes()).toBe(1)
  expect(await git(worktreePath, 'rev-parse', 'HEAD')).toBe(
    await git(repoPath, 'rev-parse', 'main')
  )
})

it('probes a slash-named local branch only during availability', async () => {
  const { root, repoPath, topicOid } = await createRepo()
  const probes = countBaseProbes()
  const worktreePath = join(root, 'slash-named')

  await createFromLocalBase(repoPath, worktreePath, 'feature/topic')

  // Absent refs/remotes/feature/topic (for-each-ref + symbolic-ref) then present refs/heads/feature/topic.
  expect(probes()).toBe(3)
  expect(await git(worktreePath, 'rev-parse', 'HEAD')).toBe(topicOid)
  expect(await git(worktreePath, 'config', '--get', 'branch.created.base')).toBe(
    'refs/heads/feature/topic'
  )
})

it('re-probes when the verified base was for a different requested base', async () => {
  const { root, repoPath, topicOid } = await createRepo()
  const mainOid = await git(repoPath, 'rev-parse', 'main')
  const probes = countBaseProbes()
  const worktreePath = join(root, 'mismatch')

  await addWorktree(repoPath, worktreePath, 'created', 'feature/topic', false, false, {
    verifiedBase: {
      baseBranch: 'main',
      effectiveBase: 'refs/heads/main',
      effectiveBaseOid: mainOid
    }
  })

  expect(probes()).toBe(3)
  expect(await git(worktreePath, 'rev-parse', 'HEAD')).toBe(topicOid)
})
