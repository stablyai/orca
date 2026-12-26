import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'

import { tmpdir } from 'node:os'

import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { CreateWorktreeArgs } from '../../../../shared/worktree/create-types'
import { resolveConfiguredGitPushTarget } from '../../../../shared/git/remotes/git-push-target-resolution'
import { removeTempDirs } from '../../../../shared/testing/remove-temp-dirs.test-support'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { addWorktree } from '../../../git/worktrees/creation/worktree-add'
import { openWorktreeCreatePathClaim } from '../../../workspaces/creation/worktree-create-in-flight'
import {
  exactNameLateCollision,
  isRefusedWorktreeAdd
} from '../../../workspaces/creation/worktree-create-exact-name'
import { runtimePathExists } from '../catalog/runtime-worktree-filesystem'
import { WorktreeCreateCollisionError } from '../../../../shared/new-workspace/worktree-create-collision'
import { WorktreeCreate } from '../../../../shared/rpc-contract/workspaces/worktree-create-params'
import { buildManagedWorktreeCreateArgs } from '../../rpc/methods/workspaces/worktree-create-args'
import { RuntimeRemoteFetchController } from '../../repositories/runtime-remote-fetch-controller'
import { resolveRuntimeLocalWorktreeCreateCandidate } from './runtime-local-worktree-create-candidate'

const roots: string[] = []
afterEach(async () => {
  await removeTempDirs(roots.splice(0))
})

async function git(cwd: string, ...argv: string[]): Promise<string> {
  return (await gitExecFileAsync(argv, { cwd })).stdout.trim()
}

async function fixture(
  remote = 'origin',
  prefix: { branchPrefix: string; branchPrefixCustom?: string } = { branchPrefix: '' }
) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-branch-reuse-')))
  roots.push(root)
  await git(root, 'init', '--quiet', 'repo')
  const repoPath = join(root, 'repo')
  await git(repoPath, 'symbolic-ref', 'HEAD', 'refs/heads/main')
  await git(repoPath, 'config', 'user.name', 'Branch Reuse Test')
  await git(repoPath, 'config', 'user.email', 'test@example.com')
  await git(repoPath, 'config', 'core.hooksPath', join(root, 'no-hooks'))
  await git(repoPath, 'commit', '--quiet', '--allow-empty', '-m', 'base')
  const branch = 'feature/nested'
  const base = `refs/remotes/${remote}/${branch}`
  await git(repoPath, 'remote', 'add', remote, repoPath)
  await git(repoPath, 'update-ref', base, 'HEAD')
  const initialTip = await git(repoPath, 'rev-parse', 'HEAD')
  const remoteTrackingBase = await new RuntimeRemoteFetchController().resolveRemoteTrackingBase(
    repoPath,
    base
  )
  const repo: Repo = { id: 'repo', path: repoPath, displayName: 'Repo', badgeColor: '', addedAt: 0 }
  const workspaceRoot = join(root, 'workspaces')
  const settings = { workspaceDir: workspaceRoot, nestWorkspaces: false, ...prefix }
  const candidate = async (request: Partial<CreateWorktreeArgs> = {}) => {
    const pathClaim = openWorktreeCreatePathClaim()
    try {
      return await resolveRuntimeLocalWorktreeCreateCandidate({
        request: {
          repoSelector: repo.id,
          name: 'My workspace',
          baseBranch: base,
          branchNameOverride: branch,
          branchIntent: 'open-existing-v2',
          ...request
        },
        repo,
        settings,
        worktreePathSettings: settings,
        workspaceRoot,
        username: '',
        baseBranch: base,
        remoteTrackingBase,
        localWorktreeGitOptions: {},
        pathClaim
      })
    } finally {
      pathClaim.release()
    }
  }
  const create = async (request: Partial<CreateWorktreeArgs> = {}) => {
    const picked = await candidate(request)
    const addResult = await addWorktree(
      repoPath,
      picked.worktreePath,
      picked.branchName,
      base,
      true,
      false,
      {
        checkoutExistingBranch: picked.checkoutExistingBranch,
        trackRemoteBranch:
          (request.branchIntent ?? 'open-existing-v2') === 'open-existing-v2' &&
          !picked.checkoutExistingBranch,
        ...(remoteTrackingBase ? { remoteTrackingBase } : {})
      }
    )
    return { ...picked, addResult }
  }
  return {
    root,
    repoPath,
    branch,
    base,
    initialTip,
    workspaceRoot,
    candidate,
    create,
    remoteTrackingBase
  }
}

describe('explicit branch reuse with real Git', () => {
  it('preserves an old V1 remote pick when the same-name local branch has diverged', async () => {
    const f = await fixture()
    await git(f.repoPath, 'checkout', '--quiet', '-b', f.branch)
    await git(f.repoPath, 'commit', '--quiet', '--allow-empty', '-m', 'local work')
    const localTip = await git(f.repoPath, 'rev-parse', 'HEAD')
    await git(f.repoPath, 'checkout', '--quiet', 'main')
    await git(f.repoPath, 'commit', '--quiet', '--allow-empty', '-m', 'remote work')
    await git(f.repoPath, 'update-ref', f.base, 'HEAD')
    const remoteTip = await git(f.repoPath, 'rev-parse', f.base)
    const request = buildManagedWorktreeCreateArgs(
      WorktreeCreate.parse({
        repo: 'repo',
        name: 'Legacy workspace',
        branchNameOverride: f.branch,
        baseBranch: f.base,
        branchIntent: 'open-existing'
      }),
      {}
    )
    const picked = await f.create({
      name: request.name,
      branchNameOverride: request.branchNameOverride,
      branchIntent: request.branchIntent
    })
    expect(picked.branchName).toBe(`${f.branch}-2`)
    expect(picked.checkoutExistingBranch).toBe(false)
    expect(await git(picked.worktreePath, 'rev-parse', 'HEAD')).toBe(remoteTip)
    expect(await git(f.repoPath, 'rev-parse', `refs/heads/${f.branch}`)).toBe(localTip)
    expect(await git(f.repoPath, 'rev-parse', f.base)).toBe(remoteTip)
  })

  for (const alias of ['feature/NESTED', 'FEATURE/nested']) {
    it(`rejects a loose ref alias of a busy branch (${alias})`, async (context) => {
      const f = await fixture()
      const busy = join(f.root, 'external-workspace')
      await git(f.repoPath, 'worktree', 'add', '--no-track', '-b', f.branch, busy, f.base)
      try {
        await git(f.repoPath, 'rev-parse', '--verify', `refs/heads/${alias}`)
      } catch {
        context.skip()
        return
      }
      await expect(f.create({ branchNameOverride: alias })).rejects.toThrow(
        'Select its exact branch name'
      )
      expect(
        (await git(f.repoPath, 'worktree', 'list', '--porcelain')).match(/^worktree /gm)
      ).toHaveLength(2)
      expect(await git(f.repoPath, 'rev-parse', `refs/heads/${f.branch}`)).toBe(f.initialTip)
    })
  }

  it.each(['diverged', 'behind'])(
    'reuses a %s local branch without changing its tip or upstream',
    async (state) => {
      const f = await fixture()
      await git(f.repoPath, 'branch', f.branch)
      await git(f.repoPath, 'config', `branch.${f.branch}.remote`, 'origin')
      await git(f.repoPath, 'config', `branch.${f.branch}.merge`, 'refs/heads/main')
      await git(f.repoPath, 'checkout', '--quiet', f.branch)
      if (state !== 'behind') {
        await git(f.repoPath, 'commit', '--quiet', '--allow-empty', '-m', 'local work')
      }
      const localTip = await git(f.repoPath, 'rev-parse', 'HEAD')
      await git(f.repoPath, 'checkout', '--quiet', 'main')
      await git(f.repoPath, 'commit', '--quiet', '--allow-empty', '-m', 'remote work')
      await git(f.repoPath, 'update-ref', f.base, 'HEAD')
      const remoteTip = await git(f.repoPath, 'rev-parse', f.base)
      await mkdir(join(f.workspaceRoot, 'My-workspace'), { recursive: true })
      const picked = await f.create()
      expect(picked.checkoutExistingBranch).toBe(true)
      expect(picked.branchName).toBe(f.branch)
      expect(await git(picked.worktreePath, 'rev-parse', 'HEAD')).toBe(localTip)
      expect(await git(f.repoPath, 'rev-parse', f.base)).toBe(remoteTip)
      expect(await git(f.repoPath, 'config', `branch.${f.branch}.merge`)).toBe('refs/heads/main')
    }
  )

  it('never implicitly adopts an idle local branch for a commit-SHA base', async () => {
    const f = await fixture()
    const mrHeadSha = await git(f.repoPath, 'rev-parse', 'HEAD')
    await git(f.repoPath, 'branch', 'TASK-123', mrHeadSha)
    const pathClaim = openWorktreeCreatePathClaim()
    let picked: Awaited<ReturnType<typeof resolveRuntimeLocalWorktreeCreateCandidate>>
    try {
      picked = await resolveRuntimeLocalWorktreeCreateCandidate({
        request: {
          repoSelector: 'repo',
          name: 'MR 42',
          baseBranch: mrHeadSha,
          branchNameOverride: 'TASK-123'
        },
        repo: { id: 'repo', path: f.repoPath, displayName: 'Repo', badgeColor: '', addedAt: 0 },
        settings: { workspaceDir: f.workspaceRoot, nestWorkspaces: false, branchPrefix: '' },
        worktreePathSettings: { workspaceDir: f.workspaceRoot, nestWorkspaces: false },
        workspaceRoot: f.workspaceRoot,
        username: '',
        baseBranch: mrHeadSha,
        remoteTrackingBase: null,
        localWorktreeGitOptions: {},
        pathClaim
      })
    } finally {
      pathClaim.release()
    }
    expect(picked.checkoutExistingBranch).toBe(false)
    expect(picked.branchName).toBe('TASK-123-2')

    await git(f.repoPath, 'checkout', '--quiet', 'TASK-123')
    await git(f.repoPath, 'commit', '--quiet', '--allow-empty', '-m', 'concurrent move')
    await git(f.repoPath, 'checkout', '--quiet', 'main')
    await addWorktree(f.repoPath, picked.worktreePath, picked.branchName, mrHeadSha, false, false)
    expect(await git(picked.worktreePath, 'rev-parse', 'HEAD')).toBe(mrHeadSha)
  })

  it('preserves implicit local-branch reuse for same-repo GitHub PRs while blocking fork PR collisions', async () => {
    const f = await fixture()
    const prHeadSha = await git(f.repoPath, 'rev-parse', 'HEAD')
    await git(f.repoPath, 'branch', 'feat/same-repo', prHeadSha)
    await git(f.repoPath, 'branch', 'feat/fork-pr', prHeadSha)
    await git(f.repoPath, 'branch', 'feat/fork-no-target', prHeadSha)

    const resolvePrCandidate = async (request: Partial<CreateWorktreeArgs>) => {
      const pathClaim = openWorktreeCreatePathClaim()
      try {
        return await resolveRuntimeLocalWorktreeCreateCandidate({
          request: {
            repoSelector: 'repo',
            name: 'PR workspace',
            baseBranch: prHeadSha,
            ...request
          },
          repo: { id: 'repo', path: f.repoPath, displayName: 'Repo', badgeColor: '', addedAt: 0 },
          settings: { workspaceDir: f.workspaceRoot, nestWorkspaces: false, branchPrefix: '' },
          worktreePathSettings: { workspaceDir: f.workspaceRoot, nestWorkspaces: false },
          workspaceRoot: f.workspaceRoot,
          username: '',
          baseBranch: prHeadSha,
          remoteTrackingBase: null,
          localWorktreeGitOptions: {},
          pathClaim
        })
      } finally {
        pathClaim.release()
      }
    }

    const sameRepo = await resolvePrCandidate({
      name: 'PR 77',
      linkedPR: 77,
      branchNameOverride: 'feat/same-repo',
      pushTarget: { remoteName: 'origin', branchName: 'feat/same-repo' }
    })
    expect(sameRepo.checkoutExistingBranch).toBe(true)
    expect(sameRepo.branchName).toBe('feat/same-repo')

    const forkWithRemoteUrl = await resolvePrCandidate({
      name: 'PR 78',
      linkedPR: 78,
      branchNameOverride: 'feat/fork-pr',
      pushTarget: {
        remoteName: 'pr-alice-repo',
        branchName: 'feat/fork-pr',
        remoteUrl: 'https://github.com/alice/repo.git'
      }
    })
    expect(forkWithRemoteUrl.checkoutExistingBranch).toBe(false)
    expect(forkWithRemoteUrl.branchName).toBe('feat/fork-pr-2')

    const forkWithoutPushTarget = await resolvePrCandidate({
      name: 'PR 79',
      linkedPR: 79,
      branchNameOverride: 'feat/fork-no-target'
    })
    expect(forkWithoutPushTarget.checkoutExistingBranch).toBe(false)
    expect(forkWithoutPushTarget.branchName).toBe('feat/fork-no-target-2')
  })

  it('reports a conflict instead of suffixing a GitLab MR branch override while still retrying worktree paths', async () => {
    const f = await fixture()
    const mrHeadSha = await git(f.repoPath, 'rev-parse', 'HEAD')
    await git(f.repoPath, 'branch', 'mr-conflict', mrHeadSha)

    const resolveMrCandidate = async (request: Partial<CreateWorktreeArgs>) => {
      const pathClaim = openWorktreeCreatePathClaim()
      try {
        return await resolveRuntimeLocalWorktreeCreateCandidate({
          request: {
            repoSelector: 'repo',
            name: 'MR workspace',
            baseBranch: mrHeadSha,
            linkedGitLabMR: 42,
            ...request
          },
          repo: { id: 'repo', path: f.repoPath, displayName: 'Repo', badgeColor: '', addedAt: 0 },
          settings: { workspaceDir: f.workspaceRoot, nestWorkspaces: false, branchPrefix: '' },
          worktreePathSettings: { workspaceDir: f.workspaceRoot, nestWorkspaces: false },
          workspaceRoot: f.workspaceRoot,
          username: '',
          baseBranch: mrHeadSha,
          remoteTrackingBase: null,
          localWorktreeGitOptions: {},
          pathClaim
        })
      } finally {
        pathClaim.release()
      }
    }

    await expect(
      resolveMrCandidate({
        branchNameOverride: 'mr-conflict'
      })
    ).rejects.toBeInstanceOf(WorktreeCreateCollisionError)

    await mkdir(join(f.workspaceRoot, 'MR-workspace'), { recursive: true })
    const pathRetried = await resolveMrCandidate({
      branchNameOverride: 'mr-free'
    })
    expect(pathRetried.branchName).toBe('mr-free')
    expect(pathRetried.worktreePath).toBe(join(f.workspaceRoot, 'MR-workspace-2'))
  })

  it('keeps a branch reused from a second remote publishing to origin', async () => {
    const f = await fixture('upstream')
    await git(f.repoPath, 'remote', 'add', 'origin', f.repoPath)
    await git(f.repoPath, 'branch', f.branch)
    const { worktreePath, checkoutExistingBranch } = await f.create()
    expect(checkoutExistingBranch).toBe(true)
    const runGit = (args: string[]) => gitExecFileAsync(args, { cwd: worktreePath })
    expect(await resolveConfiguredGitPushTarget(runGit)).toEqual({ kind: 'first-publish' })
  })
})

describe('exact-name create with real Git', () => {
  const exact = (name: string) => ({
    name,
    branchIntent: 'create-exact' as const,
    branchNameOverride: undefined
  })
  const refused = { code: 'worktree_create_exact_name_taken' }

  // Branch prefix none, so each existing branch is the candidate's own twin after host naming.
  it.each([
    ['release..fix', 'release.fix'],
    ['Login fix', 'login-fix'],
    ['🚀 launch', 'rocket-launch'],
    // The default intent would adopt this unchecked-out branch.
    ['reusable', 'reusable']
  ])('refuses %s when branch %s exists', async (name, existing) => {
    const f = await fixture()
    await git(f.repoPath, 'branch', existing)
    await expect(f.candidate(exact(name))).rejects.toMatchObject(refused)
  })

  it('maps a branch created after the check to the refusal with no workspace left', async () => {
    const f = await fixture()
    const picked = await f.candidate(exact('late race'))
    await git(f.repoPath, 'branch', picked.branchName)
    const error = await addWorktree(
      f.repoPath,
      picked.worktreePath,
      picked.branchName,
      f.base
    ).catch((failure: unknown) => failure)
    const mapped = await exactNameLateCollision(error, {
      branchName: picked.branchName,
      worktreePath: picked.worktreePath,
      pathExists: runtimePathExists
    })
    expect(mapped).toMatchObject(refused)
    await expect(runtimePathExists(picked.worktreePath)).resolves.toBe(false)
    expect(
      (await git(f.repoPath, 'worktree', 'list', '--porcelain')).match(/^worktree /gm)
    ).toHaveLength(1)
  })
})

describe('refused worktree add with real Git', () => {
  const failedAdd = (repoPath: string, worktreePath: string, branch: string) =>
    addWorktree(repoPath, worktreePath, branch, 'main').then(
      () => expect.unreachable('the add should fail'),
      (error: unknown) => error
    )

  it('separates an add refused by an existing folder or branch from a failed own checkout', async () => {
    const f = await fixture()
    const foreign = join(f.root, 'foreign')
    await mkdir(foreign)
    await writeFile(join(foreign, 'notes.txt'), 'theirs')
    expect(isRefusedWorktreeAdd(await failedAdd(f.repoPath, foreign, 'fresh'))).toBe(true)

    await git(f.repoPath, 'branch', 'taken')
    const free = join(f.root, 'free')
    expect(isRefusedWorktreeAdd(await failedAdd(f.repoPath, free, 'taken'))).toBe(true)

    const hooks = join(f.root, 'hooks')
    await mkdir(hooks)
    await writeFile(join(hooks, 'post-checkout'), '#!/bin/sh\nexit 255\n', { mode: 0o755 })
    await git(f.repoPath, 'config', 'core.hooksPath', hooks)
    const own = join(f.root, 'own')
    expect(isRefusedWorktreeAdd(await failedAdd(f.repoPath, own, 'hooked'))).toBe(false)
    await expect(runtimePathExists(own)).resolves.toBe(true)
  })
})

describe('derived branch namespace conflicts with real Git', () => {
  it('flattens a blocked parent slash and suffixes when the flattened branch is also taken', async () => {
    const f = await fixture('origin', { branchPrefix: 'custom', branchPrefixCustom: 'nwparker' })
    await git(f.repoPath, 'branch', 'nwparker/adhoc')
    const request = {
      name: 'adhoc/hourly build linux',
      branchNameOverride: undefined,
      branchIntent: 'create-new' as const
    }
    const first = await f.create(request)
    expect(first.worktreePath).toBe(join(f.workspaceRoot, 'adhoc-hourly-build-linux'))
    expect(await git(first.worktreePath, 'symbolic-ref', 'HEAD')).toBe(
      'refs/heads/nwparker/adhoc-hourly-build-linux'
    )
    const second = await f.create(request)
    expect(second.worktreePath).toBe(join(f.workspaceRoot, 'adhoc-hourly-build-linux-2'))
    expect(await git(second.worktreePath, 'symbolic-ref', 'HEAD')).toBe(
      'refs/heads/nwparker/adhoc-hourly-build-linux-2'
    )
  })

  it('spells the prefix like the stored ref folder only on case-insensitive repos', async () => {
    const f = await fixture('origin', { branchPrefix: 'custom', branchPrefixCustom: 'Team/Foo' })
    await git(f.repoPath, 'branch', 'team/foo/old')
    const request = { branchNameOverride: undefined, branchIntent: 'create-new' as const }
    await git(f.repoPath, 'config', 'core.ignorecase', 'false')
    expect((await f.candidate({ ...request, name: 'one' })).branchName).toBe('Team/Foo/one')
    await git(f.repoPath, 'config', 'core.ignorecase', 'true')
    const created = await f.create({ ...request, name: 'two' })
    expect(await git(created.worktreePath, 'symbolic-ref', 'HEAD')).toBe('refs/heads/team/foo/two')
    expect(await git(f.repoPath, 'for-each-ref', '--format=%(refname)', 'refs/heads/team')).toBe(
      'refs/heads/team/foo/old\nrefs/heads/team/foo/two'
    )
    // Packed refs match exact case only, so the configured spelling needs its own remote check.
    await git(f.repoPath, 'update-ref', 'refs/remotes/origin/Team/Foo/three', 'HEAD')
    await git(f.repoPath, 'pack-refs', '--all')
    expect((await f.candidate({ ...request, name: 'three' })).branchName).toBe('team/foo/three-2')
    // Git stores new refs in the folder on disk, even when packed refs use the configured spelling.
    await git(f.repoPath, 'branch', 'Team/Foo/packed')
    await git(f.repoPath, 'pack-refs', '--all')
    await git(f.repoPath, 'branch', 'TEAM/foo/loose')
    expect((await f.candidate({ ...request, name: 'four' })).branchName).toBe('TEAM/foo/four')

    // A create from the remote's own `feature/nested` keeps updating that branch.
    const own = await fixture('origin', { branchPrefix: 'custom', branchPrefixCustom: 'feature' })
    await git(own.repoPath, 'config', 'core.ignorecase', 'true')
    await git(own.repoPath, 'branch', 'Feature/old')
    const fromOwnBase = { branchNameOverride: undefined, branchIntent: undefined }
    expect((await own.candidate({ ...fromOwnBase, name: 'other' })).branchName).toBe(
      'Feature/other'
    )
    expect((await own.candidate({ ...fromOwnBase, name: 'nested' })).branchName).toBe(
      'feature/nested'
    )
  })
})
