import { mkdir, mkdtemp, realpath, rename, writeFile } from 'node:fs/promises'

import { tmpdir } from 'node:os'

import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import type { CreateWorktreeArgs } from '#shared/worktree/create-types'
import type { GitPushTarget } from '#shared/worktree/types'
import { resolveConfiguredGitPushTarget } from '#shared/git/remotes/git-push-target-resolution'
import { removeTempDirs } from '#shared/testing/remove-temp-dirs.test-support'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { useMacGitNames } from '../../../git/mac-git-names.test-fixture'
import { materializeWorktreePushTargetRemote } from '../../../git/remotes/worktree-push-target-materialization'
import { getUpstreamStatus } from '../../../git/source-control/upstream/upstream'
import { addWorktree } from '../../../git/worktrees/creation/worktree-add'
import { resolveLocalWorktreeCreateBase } from '../../../workspaces/creation/local-worktree-create-base'
import { fetchMissingCreateBase } from '../../../workspaces/creation/missing-create-base-fetch'
import type { CompanionRepo } from '../../../workspaces/creation/worktree-create-candidates'
import { addLocalWorktreeCheckout } from '../../../workspaces/creation/worktree-create-checkout'
import { buildCreatedWorktreeMeta } from '../../../workspaces/creation/worktree-create-meta'
import { openWorktreeCreatePathClaim } from '../../../workspaces/creation/worktree-create-in-flight'
import {
  exactNameLateCollision,
  isRefusedWorktreeAdd
} from '../../../workspaces/creation/worktree-create-exact-name'
import { createWorktreeCreateTimingRecorder } from '../../../workspaces/creation/worktree-create-timing'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { runtimePathExists } from '../catalog/runtime-worktree-filesystem'
import { WorktreeCreate } from '#shared/rpc-contract/workspaces/worktree-create-params'
import { buildManagedWorktreeCreateArgs } from '../../rpc/methods/workspaces/worktree-create-args'
import { RuntimeRemoteFetchController } from '../../repositories/runtime-remote-fetch-controller'
import { resolveRuntimeLocalWorktreeCreateBase } from './runtime-local-worktree-create-base'
import { createRuntimeLocalManagedWorktree } from './runtime-local-worktree-create'
import { resolveRuntimeLocalWorktreeCreateCandidate } from './runtime-local-worktree-create-candidate'

const roots: string[] = []
afterEach(async () => {
  vi.unstubAllEnvs()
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
  const candidate = async (
    request: Partial<CreateWorktreeArgs> = {},
    companions: CompanionRepo[] = []
  ) => {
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
        companions,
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

describe('missing base with real Git', () => {
  const resolveBase = (
    repo: Parameters<typeof fetchMissingCreateBase>[0],
    baseBranch: string,
    fetches: RuntimeRemoteFetchController
  ) =>
    resolveRuntimeLocalWorktreeCreateBase({
      repoPath: repo.path,
      baseBranch,
      localWorktreeGitOptions: {},
      allowLocalBaseFallback: false,
      resolveRemoteTrackingBase: fetches.resolveRemoteTrackingBase.bind(fetches),
      hasRemoteTrackingRef: fetches.hasRemoteTrackingRef.bind(fetches),
      refreshRemoteTrackingBase: fetches.getOrStartRemoteTrackingBaseRefresh.bind(fetches),
      fetchMissingBase: (base, options) => fetchMissingCreateBase(repo, base, fetches, options),
      timing: createWorktreeCreateTimingRecorder()
    })

  it('takes a base from the recorded remote only when origin has no branch or tag of that name', async () => {
    const { root, repoPath } = await fixture()
    const upstream = join(root, 'upstream')
    await git(root, 'clone', '--quiet', repoPath, upstream)
    for (const tag of ['v2', 'v3', 'v4', 'v5']) {
      await git(upstream, 'tag', tag)
    }
    await git(upstream, 'branch', 'v5')
    await git(repoPath, 'branch', 'v2')
    const clone = join(root, 'clone')
    await git(root, 'clone', '--quiet', '--single-branch', '--branch', 'main', repoPath, clone)
    await git(clone, 'remote', 'add', 'upstream', upstream)
    await git(repoPath, 'checkout', '--quiet', '--detach')
    await git(repoPath, 'commit', '--quiet', '--allow-empty', '-m', 'origin release')
    await git(repoPath, 'tag', 'v3')
    const repo = {
      path: clone,
      gitRemoteIdentity: { canonicalKey: 'acme/app', remoteName: 'upstream', remoteUrl: upstream }
    }
    const fetches = new RuntimeRemoteFetchController()
    const base = await resolveBase(repo, 'v2', fetches)
    expect(base.baseBranch).toBe('origin/v2')
    for (const originTag of ['v3', 'refs/tags/v3', 'v3^0']) {
      await fetchMissingCreateBase(repo, originTag, fetches)
    }
    await fetchMissingCreateBase(repo, 'v5', fetches)
    expect(await git(clone, 'tag', '--list')).toBe('')
    await fetchMissingCreateBase(repo, 'v4', fetches)
    expect(await git(clone, 'tag', '--list')).toBe('v4')
  })

  it.each([[[]], [['--single-branch', '--branch', 'main']]])(
    'prefers a branch over a tag of that name when the only remote is not origin (clone %j)',
    async (cloneArgs) => {
      const { root, repoPath } = await fixture()
      const clone = join(root, 'clone')
      await git(repoPath, 'branch', 'v2')
      await git(root, 'clone', '--quiet', '-o', 'upstream', ...cloneArgs, repoPath, clone)
      await git(repoPath, 'commit', '--quiet', '--allow-empty', '-m', 'release')
      await git(repoPath, 'tag', 'v2')
      await git(repoPath, 'tag', 'only-tag')
      const repo = {
        path: clone,
        gitRemoteIdentity: { canonicalKey: 'acme/app', remoteName: 'upstream', remoteUrl: repoPath }
      }
      const fetches = new RuntimeRemoteFetchController()
      expect((await resolveBase(repo, 'v2', fetches)).baseBranch).toBe('upstream/v2')
      expect(await git(clone, 'tag', '--list')).toBe('')
      expect((await resolveBase(repo, 'only-tag', fetches)).baseBranch).toBe('only-tag')
      expect(await git(clone, 'tag', '--list')).toBe('only-tag')
    }
  )

  it('fetches a missing tag from the recorded remote when multiple remotes exclude origin', async () => {
    const { root, repoPath } = await fixture()
    const fork = join(root, 'fork')
    await git(root, 'clone', '--quiet', repoPath, fork)
    const clone = join(root, 'clone')
    await git(
      root,
      'clone',
      '--quiet',
      '-o',
      'upstream',
      '--single-branch',
      '--branch',
      'main',
      repoPath,
      clone
    )
    await git(clone, 'remote', 'add', 'fork', fork)
    await git(repoPath, 'tag', 'only-tag')
    const taggedCommit = await git(repoPath, 'rev-parse', 'refs/tags/only-tag')
    const repo = {
      path: clone,
      gitRemoteIdentity: { canonicalKey: 'acme/app', remoteName: 'upstream', remoteUrl: repoPath }
    }
    const fetches = new RuntimeRemoteFetchController()
    expect(await git(clone, 'tag', '--list')).toBe('')
    expect((await resolveBase(repo, 'only-tag', fetches)).baseBranch).toBe('only-tag')
    expect(await git(clone, 'tag', '--list')).toBe('only-tag')
    expect(await git(clone, 'rev-parse', 'refs/tags/only-tag')).toBe(taggedCommit)
  })
})

describe('saved base with real Git', () => {
  async function cloneWithReleaseBranch() {
    const { root, repoPath } = await fixture()
    await git(repoPath, 'checkout', '--quiet', '-b', 'release/1.0')
    await git(repoPath, 'commit', '--quiet', '--allow-empty', '-m', 'release')
    const releaseTip = await git(repoPath, 'rev-parse', 'HEAD')
    await git(repoPath, 'checkout', '--quiet', 'main')
    const clone = join(root, 'clone')
    await git(root, 'clone', '--quiet', repoPath, clone)
    return { repoPath, clone, releaseTip }
  }

  const chooseReleaseBase = (clone: string) =>
    resolveLocalWorktreeCreateBase({
      repoPath: clone,
      repoWorktreeBaseRef: 'release/1.0',
      resolveDefaultBaseRef: async () => 'origin/main',
      gitOptions: {},
      probes: new RuntimeRemoteFetchController()
    })

  it('starts from the remote branch of a saved name that has no local branch', async () => {
    const { clone, releaseTip } = await cloneWithReleaseBranch()
    const chosen = await chooseReleaseBase(clone)
    expect(await git(clone, 'rev-parse', `${chosen?.baseBranch}`)).toBe(releaseTip)
  })

  it('starts from the default when the saved branch was deleted on the remote', async () => {
    const { repoPath, clone, releaseTip } = await cloneWithReleaseBranch()
    await git(repoPath, 'branch', '--quiet', '-D', 'release/1.0')
    const chosen = await chooseReleaseBase(clone)
    expect(await git(clone, 'rev-parse', 'refs/remotes/origin/release/1.0')).toBe(releaseTip)
    expect(chosen?.baseBranch).toBe('origin/main')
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

  it.each([
    ['only fails', 'exit 1', false, 0],
    ['commits before it fails', 'git commit --quiet --allow-empty -m hook && exit 1', false, 1],
    // A locked checkout is never rolled back.
    [
      'locks its checkout and sounds like a refused add of an existing branch',
      'git worktree lock "$PWD" && git branch main || exit 1',
      true,
      1
    ]
  ])('reports what is left by a hook that %s', async (_case, body, reuse, branchesLeft) => {
    const f = await fixture()
    if (reuse) {
      await git(f.repoPath, 'branch', 'hooked')
    }
    const hooks = join(f.root, 'hooks')
    await mkdir(hooks)
    await writeFile(join(hooks, 'post-checkout'), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
    await git(f.repoPath, 'config', 'core.hooksPath', hooks)
    const fetches = new RuntimeRemoteFetchController()
    const left: string[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a create that fails in its git add reads only the settings and host setups.
    const store = {
      getSettings: () => ({
        workspaceDir: f.workspaceRoot,
        nestWorkspaces: false,
        branchPrefix: 'none'
      }),
      getProjectHostSetups: () => []
    } as unknown as RuntimeStore

    await expect(
      createRuntimeLocalManagedWorktree({
        request: {
          repoSelector: 'repo',
          name: 'hooked',
          baseBranch: 'main',
          ...(reuse ? { branchNameOverride: 'hooked', branchIntent: 'open-existing-v2' } : {}),
          onUnregisteredCheckoutLeft: () => left.push('checkout'),
          onUnregisteredBranchLeft: () => left.push('branch')
        },
        repo: { id: 'repo', path: f.repoPath, displayName: 'Repo', badgeColor: '', addedAt: 0 },
        store,
        createdWithAgent: undefined,
        resolveRemoteTrackingBase: fetches.resolveRemoteTrackingBase.bind(fetches),
        hasRemoteTrackingRef: fetches.hasRemoteTrackingRef.bind(fetches),
        getOrStartRemoteTrackingBaseRefresh:
          fetches.getOrStartRemoteTrackingBaseRefresh.bind(fetches),
        fetchMissingBase: async () => undefined,
        onWorktreeMetadataPersisted: () => expect.unreachable('the create should fail'),
        rearm: { fire: () => {} },
        timing: createWorktreeCreateTimingRecorder()
      })
    ).rejects.toThrow('Preparing worktree')

    const branches = await git(f.repoPath, 'branch', '--list', 'hooked')
    expect(branches ? 1 : 0).toBe(branchesLeft)
    await expect(runtimePathExists(join(f.workspaceRoot, 'hooked'))).resolves.toBe(reuse)
    expect(left).toEqual(branchesLeft ? ['branch'] : [])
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

describe('multi-repo branch name with real Git', () => {
  // Regression: `api` could not push, and the pull Git suggests merged a colleague's commits.
  it('skips a name that another repo has, unless that repo continues the branch', async () => {
    const web = await fixture()
    const api = await fixture()
    await git(api.repoPath, 'update-ref', 'refs/remotes/origin/login', 'HEAD')
    await git(api.repoPath, 'branch', 'login-2')
    const pickBranch = async (baseBranch?: string) => {
      const request = { name: 'login', branchNameOverride: undefined, branchIntent: undefined }
      return (await web.candidate(request, [{ path: api.repoPath, baseBranch }])).branchName
    }

    expect(await pickBranch()).toBe('login-3')
    expect(await pickBranch('origin/login')).toBe('login')
  })
})

describe('push target owner with real Git', () => {
  const checkoutForReview = async (
    f: Awaited<ReturnType<typeof fixture>>,
    worktreePath: string,
    branchName: string,
    pushTarget: GitPushTarget = { remoteName: 'origin', branchName }
  ) => {
    const repo = { id: 'repo', path: f.repoPath, displayName: 'Repo', badgeColor: '', addedAt: 0 }
    const settings = {
      workspaceDir: f.workspaceRoot,
      nestWorkspaces: false,
      refreshLocalBaseRefOnWorktreeCreate: false
    }
    const { configuredPushTarget, created } = await addLocalWorktreeCheckout({
      repo,
      store: { addRetiredWorktreeName: () => {} },
      settings,
      workspaceRoot: f.workspaceRoot,
      worktreePath,
      branchName,
      branchIntent: undefined,
      checkoutExistingBranch: false,
      baseBranch: f.initialTip,
      remoteTrackingBase: null,
      verifiedBase: undefined,
      sparseDirectories: [],
      pushTarget,
      generatedNameToRetire: undefined,
      gitOptions: {},
      onCheckoutProgress: undefined,
      allowPreparedCheckout: false,
      pathExists: runtimePathExists,
      rearm: { fire: () => {} },
      timing: createWorktreeCreateTimingRecorder()
    })
    return buildCreatedWorktreeMeta({
      request: { linkedPR: 7 },
      source: 'runtime',
      repo,
      projectHostSetups: [],
      settings,
      createdAt: 1,
      taskFolder: null,
      baseRef: f.initialTip,
      branchName,
      createdBranch: created.branch,
      checkoutExistingBranch: false,
      pushTarget: configuredPushTarget,
      sparseDirectories: [],
      sparsePresetId: undefined,
      displayName: {
        requested: undefined,
        kind: 'generated',
        fallback: { requestedName: branchName, sanitizedName: branchName }
      },
      createdWithAgent: undefined
    })
  }

  it.skipIf(process.platform === 'win32')(
    'saves the branch name macOS Git stored instead of the one requested',
    async () => {
      const f = await fixture()
      await useMacGitNames(f.root)
      const worktreePath = join(f.root, 'review')
      const requested = 'cafe\u0301'
      const meta = await checkoutForReview(f, worktreePath, requested)
      expect(meta.pushTarget?.localBranchName).toBe('caf\u00e9')
      expect(meta.reviewLinkBranch).toBe('caf\u00e9')
      expect(await git(worktreePath, 'symbolic-ref', '--short', 'HEAD')).toBe('caf\u00e9')
    }
  )

  it('keeps the requested branch as owner when a hook checks out another one', async () => {
    const f = await fixture()
    const hooks = join(f.root, 'hooks')
    await mkdir(hooks)
    await writeFile(
      join(hooks, 'post-checkout'),
      '#!/bin/sh\ngit -c core.hooksPath=/dev/null checkout --quiet -b hooked\n',
      { mode: 0o755 }
    )
    await git(f.repoPath, 'config', 'core.hooksPath', hooks)
    const worktreePath = join(f.root, 'review')
    const meta = await checkoutForReview(f, worktreePath, 'fix')
    expect(await git(worktreePath, 'symbolic-ref', '--short', 'HEAD')).toBe('hooked')
    expect(meta.pushTarget?.localBranchName).toBe('fix')
    expect(meta.reviewLinkBranch).toBe('fix')
  })

  it("never pushes a fork pull request's branch to the main repository", async () => {
    const f = await fixture()
    const [main, fork] = [join(f.root, 'acme.git'), join(f.root, 'alice.git')]
    for (const bare of [main, fork]) {
      await git(f.root, 'clone', '--quiet', '--bare', f.repoPath, bare)
    }
    await git(fork, 'branch', 'fix', 'main')
    await git(f.repoPath, 'remote', 'set-url', 'origin', main)
    const remoteUrl = 'https://github.com/alice/app.git'
    await git(f.repoPath, 'config', `url.${fork}.insteadOf`, remoteUrl)
    const worktreePath = join(f.root, 'review')
    const target = { remoteName: 'pr-alice-app', branchName: 'fix', remoteUrl }
    await checkoutForReview(f, worktreePath, 'fix', target)
    expect(await getUpstreamStatus(worktreePath)).toMatchObject({ hasUpstream: false })
    await git(worktreePath, 'fetch', '--quiet')
    await git(worktreePath, 'rev-parse', '--verify', 'refs/remotes/origin/main')
    const push = async () => {
      await git(worktreePath, 'commit', '--quiet', '--allow-empty', '-m', 'agent work')
      await git(worktreePath, 'push', '--quiet').catch(() => {})
      expect(await git(main, 'branch', '--list', 'fix')).toBe('')
      return git(worktreePath, 'rev-parse', 'HEAD')
    }

    await rename(fork, `${fork}.offline`)
    await push()
    await rename(`${fork}.offline`, fork)
    const beforeSetup = await push()
    expect(await git(fork, 'rev-parse', 'fix')).toBe(beforeSetup)

    await materializeWorktreePushTargetRemote(worktreePath, target)
    expect(await git(worktreePath, 'config', 'branch.fix.remote')).toBe('pr-alice-app')
    await expect(git(worktreePath, 'config', 'branch.fix.pushRemote')).rejects.toThrow()
    const afterSetup = await push()
    expect(await git(fork, 'rev-parse', 'fix')).toBe(afterSetup)
  })
})
