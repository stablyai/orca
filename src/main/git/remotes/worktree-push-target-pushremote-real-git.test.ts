import { execFile, execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, expect, it, vi } from 'vitest'
import { getRemoteFetchRefspecs } from '../refs/fork-remotes/fork-remote-refspec'
import { composeWorktreeId } from '#shared/worktree/id'
import { hostWorktreeTarget } from '#shared/worktree/host-qualified-identity'
import { Store } from '../../persistence/loading-store/store'
import {
  cleanupUnusedWorktreePushTargetRemoteWithExec,
  hasBranchConfigUsingRemote,
  type GitRemoteExec
} from './worktree-push-target-cleanup'
import { materializeWorktreePushTargetRemote } from './worktree-push-target-materialization'
import {
  cleanupUnusedWorktreePushTargetRemote,
  reconcileOrphanedPrRemotesWithExec
} from './worktree-push-target-reconciliation'
import { migrateForkRemoteRefspecsWithExec } from './worktree-push-target-refspec-migration'
import {
  configureCreatedWorktreePushTargetWithExec,
  prepareWorktreePushTargetWithExec
} from './worktree-push-target-setup'

const execFileAsync = promisify(execFile)
const tempPaths: string[] = []

afterEach(() => {
  vi.unstubAllEnvs()
  for (const path of tempPaths.splice(0)) {
    rmSync(path, { recursive: true, force: true })
  }
})

function createRealGitRepo(prefix: string): {
  repoPath: string
  git: (...args: string[]) => void
  execGit: GitRemoteExec
} {
  const repoPath = mkdtempSync(join(tmpdir(), prefix))
  tempPaths.push(repoPath)
  const env = { ...process.env, HOME: repoPath, GIT_CONFIG_NOSYSTEM: '1' }
  const git = (...args: string[]): void => {
    execFileSync('git', args, { cwd: repoPath, env, stdio: 'ignore' })
  }
  const execGit: GitRemoteExec = (args, cwd) => execFileAsync('git', args, { cwd, env })
  git('init', '--quiet')
  return { repoPath, git, execGit }
}

it('treats a remote that only a branch pushRemote points to as still in use', async () => {
  const { repoPath, git, execGit } = createRealGitRepo('orca-pushremote-')
  git('remote', 'add', 'pr-alice', 'https://github.com/alice/orca.git')
  // Git prints this key back lowercased: `branch.alice-fix.pushremote pr-alice`.
  git('config', 'branch.alice-fix.pushRemote', 'pr-alice')

  await expect(
    hasBranchConfigUsingRemote(execGit, repoPath, {
      remoteName: 'pr-alice',
      remoteUrl: 'https://github.com/alice/orca.git'
    })
  ).resolves.toBe(true)

  const migrate = () =>
    migrateForkRemoteRefspecsWithExec(
      repoPath,
      'repo-under-test',
      { getAllWorktreeMeta: () => ({}) },
      execGit
    )
  await migrate()
  await expect(getRemoteFetchRefspecs(execGit, repoPath, 'pr-alice')).resolves.toEqual([
    '+refs/heads/*:refs/remotes/pr-alice/*'
  ])
  git('config', 'remote.pr-alice.orca-created', 'true')
  await migrate()
  await expect(getRemoteFetchRefspecs(execGit, repoPath, 'pr-alice')).resolves.toEqual([
    '+refs/heads/alice-fix*:refs/remotes/pr-alice/alice-fix*'
  ])
})

it('keeps a preserved branch tracking a differently named fork branch during migration', async () => {
  const { repoPath, git, execGit } = createRealGitRepo('orca-fork-upstream-')
  git('symbolic-ref', 'HEAD', 'refs/heads/review')
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--allow-empty', '-qm', 'init')
  git('remote', 'add', 'pr-alice', '.')
  git('config', 'remote.pr-alice.orca-created', 'true')
  git('update-ref', 'refs/remotes/pr-alice/topic', 'HEAD')
  git('update-ref', 'refs/remotes/pr-alice/spare', 'HEAD')
  git('branch', '--set-upstream-to=pr-alice/topic')

  await migrateForkRemoteRefspecsWithExec(
    repoPath,
    'repo',
    { getAllWorktreeMeta: () => ({}) },
    execGit
  )

  const upstream = await execGit(['rev-parse', '--symbolic-full-name', 'HEAD@{u}'], repoPath)
  expect(upstream.stdout.trim()).toBe('refs/remotes/pr-alice/topic')
  expect((await execGit(['branch', '-r'], repoPath)).stdout.trim()).toBe('pr-alice/topic')
  await expect(getRemoteFetchRefspecs(execGit, repoPath, 'pr-alice')).resolves.not.toContain(
    '+refs/heads/*:refs/remotes/pr-alice/*'
  )
})

it('keeps the default push remote after its last review worktree is removed', async () => {
  const { repoPath, git, execGit } = createRealGitRepo('orca-push-default-')
  const remote = { remoteName: 'pr-alice', remoteUrl: 'https://github.com/alice/orca.git' }
  git('remote', 'add', remote.remoteName, remote.remoteUrl)
  git('config', 'remote.pushDefault', remote.remoteName)

  await cleanupUnusedWorktreePushTargetRemoteWithExec(
    repoPath,
    composeWorktreeId('repo', join(repoPath, 'slot')),
    { pushTarget: { ...remote, branchName: 'review', remoteCreated: true } },
    { getAllWorktreeMeta: () => ({}) },
    execGit
  )

  const { stdout } = await execGit(['remote'], repoPath)
  expect(stdout.trim()).toBe('pr-alice')
})

const forkTarget = (owner: string) => ({
  remoteName: `pr-${owner}`,
  branchName: 'fix',
  remoteUrl: `https://github.com/${owner}/orca.git`,
  remoteCreated: true
})

/** A saved workspace that pushed to alice's fork, and its deletion. */
function createForkWorkspace() {
  const { repoPath, git, execGit } = createRealGitRepo('orca-former-target-')
  for (const owner of ['alice', 'bob']) {
    const { remoteName, remoteUrl } = forkTarget(owner)
    git('remote', 'add', remoteName, remoteUrl)
    git('config', `remote.${remoteName}.orca-created`, 'true')
  }
  const store = new Store({ serializedState: '{}' })
  const row = (folder: string) =>
    hostWorktreeTarget({ id: composeWorktreeId('repo', join(repoPath, folder)), hostId: 'local' })
  store.setWorktreeMeta(row('slot'), { linkedPR: 12, pushTarget: forkTarget('alice') })
  return {
    git,
    store,
    row,
    remotesAfterDelete: async () => {
      const { id } = row('slot')
      await cleanupUnusedWorktreePushTargetRemote(
        repoPath,
        id,
        store.getAllWorktreeMeta()[id],
        store
      )
      return (await execGit(['remote'], repoPath)).stdout.trim().split('\n')
    }
  }
}

it.each([
  ['unlinked', [{ linkedPR: null }], ['pr-bob']],
  ['replaced', [{ linkedPR: 99 }], ['pr-bob']],
  ['replaced by another fork', [{ linkedPR: 99 }, { pushTarget: forkTarget('bob') }], ['']]
])(
  'removes the remote with its workspace after its pull request is %s',
  async (_name, updates, left) => {
    const { store, row, remotesAfterDelete } = createForkWorkspace()
    for (const update of updates) {
      const { pushTarget } = store.setWorktreeMeta(row('slot'), update)
      expect(pushTarget?.remoteName).not.toBe('pr-alice')
    }

    expect(await remotesAfterDelete()).toEqual(left)
  }
)

it.each<[string, (workspace: ReturnType<typeof createForkWorkspace>) => void]>([
  [
    'another workspace pushes to it',
    ({ store, row }) => store.setWorktreeMeta(row('other'), { pushTarget: forkTarget('alice') })
  ],
  ['a branch tracks it', ({ git }) => git('config', 'branch.kept.remote', 'pr-alice')],
  [
    'its address changed',
    ({ git }) => git('remote', 'set-url', 'pr-alice', 'https://github.com/carol/orca.git')
  ],
  ['the user made it', ({ git }) => git('config', '--unset', 'remote.pr-alice.orca-created')]
])('keeps the remote of an unlinked pull request when %s', async (_name, arrange) => {
  const workspace = createForkWorkspace()
  workspace.store.setWorktreeMeta(workspace.row('slot'), { linkedPR: null })
  arrange(workspace)

  expect(await workspace.remotesAfterDelete()).toContain('pr-alice')
})

it('narrows a reused fork remote only when Orca created it', async () => {
  const { repoPath, git, execGit } = createRealGitRepo('orca-reused-fork-')
  const wide = '+refs/heads/*:refs/remotes/fork/*'
  const custom = '+refs/heads/release/*:refs/remotes/fork/release/*'
  const remoteUrl = 'https://github.com/alice/orca.git'
  git('remote', 'add', 'fork', remoteUrl)
  const offline: GitRemoteExec = async (args, cwd) =>
    args[0] === 'fetch' ? { stdout: '' } : execGit(args, cwd)
  const reuse = (branchName: string, createdByOrca: boolean) =>
    prepareWorktreePushTargetWithExec(
      offline,
      repoPath,
      { remoteName: 'pr-alice', branchName, remoteUrl },
      () => createdByOrca,
      async () => false
    )

  await reuse('a', false)
  await expect(getRemoteFetchRefspecs(execGit, repoPath, 'fork')).resolves.toEqual([wide])

  git('config', '--replace-all', 'remote.fork.fetch', custom)
  await reuse('release/1', false)
  await reuse('a', false)
  await reuse('a', false)
  await expect(getRemoteFetchRefspecs(execGit, repoPath, 'fork')).resolves.toEqual([
    custom,
    '+refs/heads/a*:refs/remotes/fork/a*'
  ])
  await expect(execGit(['config', '--get', 'remote.fork.tagOpt'], repoPath)).rejects.toThrow()

  const excluded = '^refs/heads/dep/*'
  git('config', '--replace-all', 'remote.fork.fetch', wide)
  git('config', '--add', 'remote.fork.fetch', excluded)
  await reuse('dep/x', false)
  await expect(getRemoteFetchRefspecs(execGit, repoPath, 'fork')).resolves.toEqual([wide, excluded])

  git('config', '--replace-all', 'remote.fork.fetch', wide)
  await reuse('a', true)
  await expect(getRemoteFetchRefspecs(execGit, repoPath, 'fork')).resolves.toEqual([
    '+refs/heads/a*:refs/remotes/fork/a*'
  ])
})

it('sets the remote upstream even when a tag and local branch share its short name', async () => {
  const { repoPath, git, execGit } = createRealGitRepo('orca-upstream-')
  git('symbolic-ref', 'HEAD', 'refs/heads/review')
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--allow-empty', '-qm', 'init')
  git('remote', 'add', 'origin', '.')
  git('update-ref', 'refs/remotes/origin/feature', 'HEAD')
  git('tag', 'origin/feature')
  git('branch', 'origin/feature')

  await configureCreatedWorktreePushTargetWithExec(execGit, repoPath, 'review', {
    remoteName: 'origin',
    branchName: 'feature'
  })

  const { stdout } = await execGit(['rev-parse', '--symbolic-full-name', '@{upstream}'], repoPath)
  expect(stdout.trim()).toBe('refs/remotes/origin/feature')
})

it('counts a preserved branch that shares a tag name as existing', async () => {
  const { repoPath, git, execGit } = createRealGitRepo('orca-branch-tag-')
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--allow-empty', '-qm', 'init')
  git('branch', 'release-2.0')
  git('tag', 'release-2.0')
  git('remote', 'add', 'pr-alice', 'https://github.com/alice/orca.git')
  git('config', 'branch.release-2.0.remote', 'pr-alice')

  await expect(
    hasBranchConfigUsingRemote(
      execGit,
      repoPath,
      { remoteName: 'pr-alice', remoteUrl: 'https://github.com/alice/orca.git' },
      { requireExistingBranch: true }
    )
  ).resolves.toBe(true)
})

it('keeps tracking refs when a new workspace claims the path before branch cleanup', async () => {
  const { repoPath, git, execGit } = createRealGitRepo('orca-remote-reuse-')
  const id = composeWorktreeId('repo', join(repoPath, 'slot'))
  const remote = { remoteName: 'pr-alice', remoteUrl: 'https://github.com/alice/orca.git' }
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--allow-empty', '-qm', 'init')
  git('remote', 'add', remote.remoteName, remote.remoteUrl)
  git('update-ref', 'refs/remotes/pr-alice/next', 'HEAD')
  const store = new Store({ serializedState: '{}' })
  store.setWorktreeMeta(hostWorktreeTarget({ id, hostId: 'ssh:other' }), {})
  const successor = hostWorktreeTarget({ id, hostId: 'local' })
  store.setWorktreeMeta(successor, {
    pushTarget: { ...remote, branchName: 'next' }
  })

  await cleanupUnusedWorktreePushTargetRemoteWithExec(
    repoPath,
    id,
    { pushTarget: { ...remote, branchName: 'old', remoteCreated: true } },
    store,
    execGit,
    'local'
  )

  store.setWorktreeMeta(
    hostWorktreeTarget({ id: composeWorktreeId('repo', join(repoPath, 'gone')), hostId: 'local' }),
    {
      pushTarget: { ...remote, branchName: 'gone', remoteCreated: true }
    }
  )
  await reconcileOrphanedPrRemotesWithExec(repoPath, 'repo', store, execGit, [
    join(repoPath, 'slot')
  ])
  await reconcileOrphanedPrRemotesWithExec(repoPath, 'repo', store, execGit, async () => {
    const moved = join(repoPath, 'moved')
    store.parts.metadata.migrateWorktreeIdentity(successor, composeWorktreeId('repo', moved))
    return [moved]
  })

  const refs = await execGit(['for-each-ref', '--format=%(refname)', 'refs/remotes'], repoPath)
  expect(refs.stdout.trim()).toBe('refs/remotes/pr-alice/next')
})

it.skipIf(process.platform === 'win32')(
  'keeps a shared fork remote for sibling worktrees while the fetch that added it hangs and fails',
  async () => {
    const { repoPath, git, execGit } = createRealGitRepo('orca-fork-siblings-')
    const [started, gate] = [join(repoPath, 'started'), join(repoPath, 'gate')]
    const branches = ['feature-a', 'feature-b']
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--allow-empty', '-qm', 'init')
    for (const branch of ['stuck', 'stuck-twin', ...branches]) {
      git('worktree', 'add', '--quiet', '-b', branch, join(repoPath, branch))
    }
    execFileSync('mkfifo', [started, gate])
    const ssh = join(repoPath, 'ssh.sh')
    writeFileSync(ssh, `#!/bin/sh\n: > '${started}'\ncat '${gate}'\nexit 1\n`, { mode: 0o755 })
    vi.stubEnv('GIT_SSH_COMMAND', `'${ssh}'`)
    git('config', 'ssh.variant', 'simple')
    git('remote', 'add', 'origin', 'git@github.com:stablyai/orca.git')
    const setUp = (branchName: string, folder = branchName) =>
      materializeWorktreePushTargetRemote(join(repoPath, folder), {
        remoteName: 'pr-alice-orca',
        branchName,
        remoteUrl: 'git@github.com:alice/orca.git'
      })

    const stuck = expect(setUp('stuck')).rejects.toThrow()
    await readFile(started)
    for (const branch of ['stuck', ...branches]) {
      git('update-ref', `refs/remotes/pr-alice-orca/${branch}`, 'HEAD')
    }
    const twin = expect(setUp('stuck', 'stuck-twin')).rejects.toThrow()
    await Promise.all(branches.map((branch) => setUp(branch)))
    await writeFile(gate, '')
    await Promise.all([stuck, twin])

    expect((await execGit(['remote'], repoPath)).stdout).toBe('origin\npr-alice-orca\n')
    for (const branchName of branches) {
      const upstream = ['rev-parse', '--abbrev-ref', `${branchName}@{upstream}`]
      expect((await execGit(upstream, repoPath)).stdout).toBe(`pr-alice-orca/${branchName}\n`)
    }
    await expect(execGit(['config', 'branch.stuck-twin.remote'], repoPath)).rejects.toThrow()
  }
)
