import { mkdir, mkdtemp, realpath } from 'node:fs/promises'

import { tmpdir } from 'node:os'

import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { CreateWorktreeArgs } from '../../../../shared/worktree/create-types'
import { removeTempDirs } from '../../../../shared/testing/remove-temp-dirs.test-support'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { addSparseWorktree } from '../../../git/worktrees/creation/worktree-sparse-add'
import { addWorktree } from '../../../git/worktrees/creation/worktree-add'
import { openWorktreeCreatePathClaim } from '../../../workspaces/creation/worktree-create-in-flight'
import { exactNameLateCollision } from '../../../workspaces/creation/worktree-create-exact-name'
import { pendingWorktreeRemovals } from '../../../workspaces/removal/worktree-removal-table'
import { runtimePathExists } from '../catalog/runtime-worktree-filesystem'
import { WorktreeCreateCollisionError } from '../../../../shared/new-workspace/worktree-create-collision'
import { WorktreeCreate } from '../../../../shared/rpc-contract/workspaces/worktree-create-params'
import { buildManagedWorktreeCreateArgs } from '../../rpc/methods/workspaces/worktree-create-args'
import { RuntimeRemoteFetchController } from '../../repositories/runtime-remote-fetch-controller'
import { createWorktreeCreateTimingRecorder } from '../../../workspaces/creation/worktree-create-timing'
import { resolveRuntimeLocalWorktreeCreateBase } from './runtime-local-worktree-create-base'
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

  it('rejects the exact branch when an older checkout recorded a case alias', async (context) => {
    const f = await fixture()
    const alias = 'feature/NESTED'
    const busy = join(f.root, 'alias-workspace')
    await git(f.repoPath, 'branch', f.branch)
    try {
      await git(f.repoPath, 'rev-parse', '--verify', `refs/heads/${alias}`)
    } catch {
      context.skip()
      return
    }
    await git(f.repoPath, 'worktree', 'add', busy, alias)
    expect(await git(busy, 'symbolic-ref', 'HEAD')).toBe(`refs/heads/${alias}`)
    // Git for Windows lists worktree paths with forward slashes.
    const listedBusy = process.platform === 'win32' ? busy.replaceAll('\\', '/') : busy
    await expect(f.create()).rejects.toThrow(`already checked out at "${listedBusy}"`)
    expect(
      (await git(f.repoPath, 'worktree', 'list', '--porcelain')).match(/^worktree /gm)
    ).toHaveLength(2)
  })

  it('allows distinct case-sensitive branches even when their commits are identical', async (context) => {
    const f = await fixture()
    await git(
      f.repoPath,
      'worktree',
      'add',
      '--no-track',
      '-b',
      f.branch,
      join(f.root, 'busy'),
      f.base
    )
    const other = 'feature/NESTED'
    const resolvesAlias = await git(
      f.repoPath,
      'rev-parse',
      '--verify',
      `refs/heads/${other}`
    ).then(
      () => true,
      () => false
    )
    if (resolvesAlias) {
      context.skip()
      return
    }
    await git(f.repoPath, 'branch', other, f.base)
    const picked = await f.create({ branchNameOverride: other })
    expect(picked.checkoutExistingBranch).toBe(true)
    expect(await git(picked.worktreePath, 'symbolic-ref', 'HEAD')).toBe(`refs/heads/${other}`)
  })

  it.each([false, true])(
    'creates from a ref outside a restricted fetch refspec (sparse=%s)',
    async (sparse) => {
      const f = await fixture('team/upstream')
      await git(
        f.repoPath,
        'config',
        'remote.team/upstream.fetch',
        '+refs/heads/main:refs/remotes/team/upstream/main'
      )
      const picked = await f.candidate()
      const create = sparse
        ? addSparseWorktree(
            f.repoPath,
            picked.worktreePath,
            picked.branchName,
            ['src'],
            f.base,
            false,
            { trackRemoteBranch: true, remoteTrackingBase: f.remoteTrackingBase ?? undefined }
          )
        : addWorktree(f.repoPath, picked.worktreePath, picked.branchName, f.base, false, false, {
            trackRemoteBranch: true,
            remoteTrackingBase: f.remoteTrackingBase ?? undefined
          })
      await create

      expect(await git(picked.worktreePath, 'rev-parse', 'HEAD')).toBe(f.initialTip)
      expect(await git(picked.worktreePath, 'symbolic-ref', 'HEAD')).toBe(`refs/heads/${f.branch}`)

      expect(await git(f.repoPath, 'config', 'remote.team/upstream.fetch')).toBe(
        '+refs/heads/main:refs/remotes/team/upstream/main'
      )
    }
  )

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

  it('pins the selected branch across workspace path collisions', async () => {
    const f = await fixture()
    await mkdir(join(f.workspaceRoot, 'My-workspace'), { recursive: true })
    const picked = await f.candidate()
    expect(picked.worktreePath).toBe(join(f.workspaceRoot, 'My-workspace-2'))
    expect(picked.branchName).toBe(f.branch)
  })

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
})

describe('cleanup ownership before candidate fallbacks', () => {
  it('keeps generated allocation and ordinary collision suffixes', async () => {
    const f = await fixture()
    const path = join(f.workspaceRoot, 'nautilus')
    const record = {
      worktreeId: `repo::${path}`,
      repoId: 'repo',
      repoPath: f.repoPath,
      worktreePath: path,
      branch: 'nautilus',
      head: f.initialTip,
      deleteBranch: true,
      force: true,
      requestedAt: 0
    }
    pendingWorktreeRemovals.set(record.worktreeId, record)
    try {
      const generated = await f.candidate({
        name: 'nautilus',
        nameWasGenerated: true,
        branchNameOverride: undefined,
        branchIntent: 'create-new'
      })
      expect(generated.worktreePath).toBe(join(f.workspaceRoot, 'nautilus-2'))
      expect(generated.branchName).toBe('nautilus-2')
      await git(f.repoPath, 'branch', 'occupied')
      const ordinary = await f.candidate({
        name: 'ordinary',
        branchNameOverride: 'occupied',
        branchIntent: 'create-new'
      })
      expect(ordinary.branchName).toBe('occupied-2')
      expect(ordinary.worktreePath).toBe(join(f.workspaceRoot, 'ordinary-2'))
    } finally {
      pendingWorktreeRemovals.delete(record.worktreeId)
    }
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

  it('creates under this host prefix when only another prefix has the leaf', async () => {
    const f = await fixture('origin', { branchPrefix: 'custom', branchPrefixCustom: 'brennan' })
    await git(f.repoPath, 'branch', 'alice/login-fix')
    const picked = await f.create(exact('login fix'))
    expect(picked.branchName).toBe('brennan/login-fix')
    expect(picked.worktreePath).toBe(join(f.workspaceRoot, 'login-fix'))
    expect(await git(picked.worktreePath, 'symbolic-ref', 'HEAD')).toBe(
      'refs/heads/brennan/login-fix'
    )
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

  // Git creates the branch before it checks the path, so this request may have left a branch.
  it('keeps a late path collision an operational failure', async () => {
    const f = await fixture()
    const picked = await f.candidate(exact('late path'))
    await mkdir(join(picked.worktreePath, 'occupied'), { recursive: true })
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
    expect(mapped).toBe(error)
    expect(mapped).not.toMatchObject(refused)
  })
})

describe('derived slash branches with real Git', () => {
  it('keeps branch hierarchy, a flat checkout path and matching collision suffixes', async () => {
    const f = await fixture('origin', { branchPrefix: 'custom', branchPrefixCustom: 'team' })
    const request = {
      name: 'feature/tti_fix_1440',
      branchNameOverride: undefined,
      branchIntent: 'create-new' as const
    }
    const first = await f.create(request)
    expect(first.worktreePath).toBe(join(f.workspaceRoot, 'feature-tti_fix_1440'))
    expect(await git(first.worktreePath, 'symbolic-ref', 'HEAD')).toBe(
      'refs/heads/team/feature/tti_fix_1440'
    )
    const second = await f.create(request)
    expect(second.worktreePath).toBe(join(f.workspaceRoot, 'feature-tti_fix_1440-2'))
    expect(await git(second.worktreePath, 'symbolic-ref', 'HEAD')).toBe(
      'refs/heads/team/feature/tti_fix_1440-2'
    )
  })

  it('normalizes reserved ref segments without changing the directory name', async () => {
    const f = await fixture()
    const picked = await f.create({
      name: '/feature.lock//.中文 fix../item.lock.lock/',
      branchNameOverride: undefined,
      branchIntent: 'create-new'
    })
    expect(picked.worktreePath).toBe(
      join(f.workspaceRoot, 'feature.lock-.中文-fix.-item.lock.lock')
    )
    expect(await git(picked.worktreePath, 'symbolic-ref', 'HEAD')).toBe(
      'refs/heads/feature-lock/中文-fix/item.lock-lock'
    )
  })
})

describe('derived branch namespace conflicts with real Git', () => {
  it('refuses an occupied parent in create-exact without changing the requested hierarchy', async () => {
    const f = await fixture()
    await git(f.repoPath, 'branch', 'feature')
    await expect(
      f.candidate({
        name: 'feature/x',
        branchNameOverride: undefined,
        branchIntent: 'create-exact'
      })
    ).rejects.toBeInstanceOf(WorktreeCreateCollisionError)
    expect(await git(f.repoPath, 'for-each-ref', '--format=%(refname)', 'refs/heads/')).toBe(
      'refs/heads/feature\nrefs/heads/main'
    )
  })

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

  it('flattens multiple blocked ancestor slashes iteratively', async () => {
    const f = await fixture('origin', { branchPrefix: 'custom', branchPrefixCustom: 'nwparker' })
    await git(f.repoPath, 'branch', 'nwparker')
    await git(f.repoPath, 'branch', 'nwparker-adhoc')
    const picked = await f.create({
      name: 'adhoc/hourly build linux',
      branchNameOverride: undefined,
      branchIntent: 'create-new'
    })
    expect(picked.worktreePath).toBe(join(f.workspaceRoot, 'adhoc-hourly-build-linux'))
    expect(await git(picked.worktreePath, 'symbolic-ref', 'HEAD')).toBe(
      'refs/heads/nwparker-adhoc-hourly-build-linux'
    )
  })

  it('flattens a slash blocked by a remote-tracking ancestor branch', async () => {
    const f = await fixture('origin', { branchPrefix: 'custom', branchPrefixCustom: 'nwparker' })
    const head = await git(f.repoPath, 'rev-parse', 'HEAD')
    await git(f.repoPath, 'update-ref', 'refs/remotes/origin/nwparker/adhoc', head)
    const picked = await f.create({
      name: 'adhoc/hourly build linux',
      branchNameOverride: undefined,
      branchIntent: 'create-new'
    })
    expect(picked.worktreePath).toBe(join(f.workspaceRoot, 'adhoc-hourly-build-linux'))
    expect(await git(picked.worktreePath, 'symbolic-ref', 'HEAD')).toBe(
      'refs/heads/nwparker/adhoc-hourly-build-linux'
    )
    await expect(
      f.candidate({
        name: 'adhoc/hourly build linux',
        branchNameOverride: undefined,
        branchIntent: 'create-exact'
      })
    ).rejects.toBeInstanceOf(WorktreeCreateCollisionError)
  })

  it('suffixes a name occupied by descendants while keeping the checkout flat', async () => {
    const f = await fixture()
    await git(f.repoPath, 'branch', 'feature/x')
    const picked = await f.create({
      name: 'feature',
      branchNameOverride: undefined,
      branchIntent: 'create-new'
    })
    expect(picked.worktreePath).toBe(join(f.workspaceRoot, 'feature-2'))
    expect(await git(picked.worktreePath, 'symbolic-ref', 'HEAD')).toBe('refs/heads/feature-2')
  })

  it('suffixes a name that is a folder of a remote-tracking branch', async () => {
    const f = await fixture()
    const request = { branchNameOverride: undefined, branchIntent: 'create-new' } as const
    expect((await f.candidate({ ...request, name: 'feature' })).branchName).toBe('feature-2')
    expect((await f.candidate({ ...request, name: 'feature/nested' })).branchName).toBe(
      'feature/nested-2'
    )
  })
})

describe('bare base name with real Git', () => {
  async function createFromBareBase(f: Awaited<ReturnType<typeof fixture>>, name: string) {
    const fetches = new RuntimeRemoteFetchController()
    const { baseBranch, remoteTrackingBase, verifiedBase } =
      await resolveRuntimeLocalWorktreeCreateBase({
        repoPath: f.repoPath,
        baseBranch: name,
        localWorktreeGitOptions: {},
        allowLocalBaseFallback: false,
        resolveRemoteTrackingBase: (...args) => fetches.resolveRemoteTrackingBase(...args),
        hasRemoteTrackingRef: (...args) => fetches.hasRemoteTrackingRef(...args),
        fetchRemote: (...args) => fetches.fetchRemoteWithCache(...args),
        refreshRemoteTrackingBase: (...args) =>
          fetches.getOrStartRemoteTrackingBaseRefresh(...args),
        timing: createWorktreeCreateTimingRecorder()
      })
    const worktreePath = join(f.root, 'created')
    await addWorktree(f.repoPath, worktreePath, 'me/fix', baseBranch, false, false, {
      ...(remoteTrackingBase ? { remoteTrackingBase } : {}),
      ...(verifiedBase ? { verifiedBase } : {})
    })
    return worktreePath
  }

  // Git 2.55 and older check out the remote's branch itself and ignore `-b`.
  it.each(['develop', 'feature/nested'])(
    'starts the requested branch from remote-only %s',
    async (name) => {
      const f = await fixture()
      await git(f.repoPath, 'update-ref', `refs/remotes/origin/${name}`, f.initialTip)
      await git(f.repoPath, 'commit', '--quiet', '--allow-empty', '-m', 'main only')
      const worktreePath = await createFromBareBase(f, name)
      expect(await git(worktreePath, 'symbolic-ref', 'HEAD')).toBe('refs/heads/me/fix')
      expect(await git(worktreePath, 'rev-parse', 'HEAD')).toBe(f.initialTip)
      expect(await git(f.repoPath, 'config', 'branch.me/fix.base')).toBe(
        `refs/remotes/origin/${name}`
      )
    }
  )

  it('keeps a newly fetched tag ahead of a same-name tracking branch', async () => {
    const f = await fixture()
    const upstream = await fixture()
    await git(upstream.repoPath, 'tag', 'develop')
    await git(upstream.repoPath, 'commit', '--quiet', '--allow-empty', '-m', 'branch tip')
    await git(upstream.repoPath, 'branch', 'develop')
    await git(f.repoPath, 'remote', 'set-url', 'origin', upstream.repoPath)
    await git(f.repoPath, 'fetch', '--no-tags', 'origin')

    const worktreePath = await createFromBareBase(f, 'develop')
    expect(await git(worktreePath, 'rev-parse', 'HEAD')).toBe(upstream.initialTip)
  })
})
