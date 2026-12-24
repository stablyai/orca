import { mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { removeTempDirs } from '../../../../shared/testing/remove-temp-dirs.test-support'
import * as gitRunner from '../../../git/command-runner/git-exec-file'
import { addWorktree } from '../../../git/worktrees/creation/worktree-add'
import { createWorktreeCreateTimingRecorder } from '../../../workspaces/creation/worktree-create-timing'
import { RuntimeRemoteFetchController } from '../../repositories/runtime-remote-fetch-controller'
import { resolveRuntimeLocalWorktreeCreateBase } from './runtime-local-worktree-create-base'

// Perf contract (#65450 regression): a local base is probed once before naming and that verified ref/OID is reused by `worktree add`.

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

async function createFromLocalBase(repoPath: string, worktreePath: string, baseBranch: string) {
  const base = await resolveRuntimeLocalWorktreeCreateBase({
    repoPath,
    baseBranch,
    localWorktreeGitOptions: {},
    allowLocalBaseFallback: false,
    resolveRemoteTrackingBase: async () => null,
    hasRemoteTrackingRef: async () => false,
    fetchRemote: async () => {},
    refreshRemoteTrackingBase: async () => ({ ok: true }),
    timing: createWorktreeCreateTimingRecorder()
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

// #79059: avoid a duplicate origin contact without masking a stale bare workspace base.
it.for([
  'standard',
  'restricted',
  'negative',
  'deleted',
  'conditional',
  'policy',
  'temporary',
  'repointed',
  'overwritten',
  'submodules'
])(
  'reuses only a confirmed origin refresh for a nested bare base (%s)',
  async (mapping, context) => {
    const { root, repoPath, topicOid } = await createRepo()
    const version = /^git version (\d+)\.(\d+)/.exec(await git(repoPath, '--version'))
    if (mapping === 'standard' && version?.[1] === '2' && Number(version[2]) < 41) {
      context.skip()
    }
    const remote = join(root, 'origin.git')
    const branch = 'feature/topic'
    const ref = `refs/remotes/origin/${branch}`
    await git(root, 'clone', '--quiet', '--bare', repoPath, remote)
    await git(repoPath, 'branch', '-D', branch)
    await git(repoPath, 'remote', 'add', 'origin', remote)
    await git(repoPath, 'fetch', 'origin')
    const tip = await git(repoPath, 'rev-parse', 'HEAD')
    if (mapping === 'deleted') {
      await git(remote, 'branch', '-D', branch)
    } else if (mapping === 'conditional') {
      await git(repoPath, 'config', 'includeIf.onbranch:other.path', './other-config')
    } else if (mapping === 'submodules') {
      await writeFile(join(repoPath, '.gitmodules'), '')
      await git(repoPath, 'add', '.gitmodules')
    } else if (mapping === 'restricted' || mapping === 'negative') {
      await git(remote, 'update-ref', `refs/heads/${branch}`, tip)
      const args =
        mapping === 'negative'
          ? ['--add', 'remote.origin.fetch', '^refs/heads/feature/*']
          : ['remote.origin.fetch', '+refs/heads/main:refs/remotes/origin/main']
      await git(repoPath, 'config', ...args)
    }
    const replacement = join(root, 'replacement.git')
    if (mapping === 'temporary' || mapping === 'repointed') {
      await git(root, 'clone', '--quiet', '--bare', remote, replacement)
      await git(replacement, 'update-ref', `refs/heads/${branch}`, tip)
    }
    const controller = new RuntimeRemoteFetchController()
    const original = gitRunner.gitExecFileAsync
    let fetchCount = 0
    vi.spyOn(gitRunner, 'gitExecFileAsync').mockImplementation(async (args, options) => {
      if (args.includes('fetch')) {
        fetchCount++
        if (mapping === 'temporary' && fetchCount === 1) {
          await git(repoPath, 'remote', 'set-url', 'origin', replacement)
          try {
            return await original(args, options)
          } finally {
            await git(repoPath, 'remote', 'set-url', 'origin', remote)
          }
        }
      }
      return original(args, options)
    })
    const base = await resolveRuntimeLocalWorktreeCreateBase({
      repoPath,
      baseBranch: branch,
      localWorktreeGitOptions: {},
      allowLocalBaseFallback: false,
      resolveRemoteTrackingBase: (...args) => controller.resolveRemoteTrackingBase(...args),
      hasRemoteTrackingRef: (...args) => controller.hasRemoteTrackingRef(...args),
      fetchRemote: (...args) => controller.fetchRemoteWithCache(...args),
      refreshRemoteTrackingBase: (...args) =>
        controller.getOrStartRemoteTrackingBaseRefresh(...args),
      timing: createWorktreeCreateTimingRecorder()
    })
    expect(base.remoteTrackingBase?.ref).toBe(ref)
    if (mapping === 'repointed') {
      await git(repoPath, 'remote', 'set-url', 'origin', replacement)
    } else if (mapping === 'policy') {
      await git(repoPath, 'config', 'ssh.variant', 'ssh')
    } else if (mapping === 'overwritten') {
      await git(repoPath, 'update-ref', ref, tip)
    }
    const result = await controller.getOrStartRemoteTrackingBaseRefresh(
      repoPath,
      base.remoteTrackingBase!
    )
    expect(result.ok).toBe(mapping !== 'deleted')
    expect(fetchCount).toBe(mapping === 'standard' ? 1 : 2)
    expect(await git(repoPath, 'rev-parse', ref)).toBe(
      ['restricted', 'negative', 'repointed'].includes(mapping) ? tip : topicOid
    )
  }
)
