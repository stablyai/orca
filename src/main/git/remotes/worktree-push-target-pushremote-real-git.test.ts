import { execFile, execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, expect, it, vi } from 'vitest'
import { getRemoteFetchRefspecs } from '../refs/fork-remotes/fork-remote-refspec'
import { composeWorktreeId } from '#shared/worktree/id'
import { hostWorktreeTarget } from '#shared/worktree/host-qualified-identity'
import { Store } from '../../persistence/loading-store/store'
import { CLAUDE_STRUCTURED_AGENT } from '../../claude/structured/claude-structured-agent-definition'
import { agentSessionRecordFixture } from '../../native-chat/testing/agent-session-record-test-fixture'
import {
  composeStructuredLaunch,
  structuredAgentLaunchSources
} from '../../runtime/agent-session/launch/structured-agent-launch-composition'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  createsBranchOfUnknownFork,
  recordPullRequestForkLookup
} from '../../github/pull-requests/start-points/unknown-pull-request-forks'
import { agentModelCatalogDeps } from '../../runtime/session-tabs/chat/agent-model-catalog-deps'
import {
  cleanupUnusedWorktreePushTargetRemoteWithExec,
  hasBranchConfigUsingRemote,
  type GitRemoteExec
} from './worktree-push-target-cleanup'
import {
  prepareCreatedWorktreePushRoute,
  updateWorktreePushRoute
} from './worktree-fork-push-route'
import { materializeWorktreePushTargetRemote } from './worktree-push-target-materialization'
import { reconcileOrphanedPrRemotesWithExec } from './worktree-push-target-reconciliation'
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

/** `acme/app` is the main repository, and `alice/app` the fork whose `fix-typo` branch is checked out. */
function createForkPullRequestRepo(sshGuard = '', host = 'git@github.com:', group = '') {
  const { repoPath, git, execGit } = createRealGitRepo('orca-fork-pr-')
  const [hub, worktreePath] = [join(repoPath, 'hub'), join(repoPath, 'fix-typo')]
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--allow-empty', '-qm', 'init')
  for (const owner of ['acme', 'alice']) {
    mkdirSync(join(hub, owner, group), { recursive: true })
    git('clone', '--quiet', '--bare', repoPath, join(hub, owner, group, 'app.git'))
  }
  git('push', '--quiet', join(hub, 'alice', group, 'app.git'), 'HEAD:refs/heads/fix-typo')
  git('push', '--quiet', join(hub, 'acme', group, 'app.git'), 'HEAD:refs/merge-requests/7/head')
  const ssh = join(repoPath, 'ssh.sh')
  writeFileSync(ssh, `#!/bin/sh\n${sshGuard}\ncd '${hub}' && eval "$2"\n`, { mode: 0o755 })
  vi.stubEnv('GIT_SSH_COMMAND', `'${ssh}'`)
  git('config', 'core.sshCommand', `'${ssh}'`)
  git('config', 'ssh.variant', 'simple')
  git('config', 'push.autoSetupRemote', 'true')
  git('remote', 'add', 'origin', `${host}acme/${group}app.git`)
  git('worktree', 'add', '--quiet', '-b', 'fix-typo', worktreePath)
  const pushed = async (owner: string) => {
    const args = ['log', '--branches', '--format=%D %s', '--grep=agent work']
    return (await execGit(args, join(hub, owner, group, 'app.git'))).stdout.trim()
  }
  /** A plain push, as an agent runs it, and the branch each repository got it on. */
  const pushAgentWork = async () => {
    const commit = ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--allow-empty', '-qm']
    await execGit([...commit, 'agent work'], worktreePath)
    await execGit(['push', '--quiet'], worktreePath).catch(() => undefined)
    return { acme: await pushed('acme'), alice: await pushed('alice') }
  }
  return { repoPath, worktreePath, git, pushAgentWork }
}

// Each case once put the contributor's commits in the main repository.
it.skipIf(process.platform === 'win32').each([
  ['is ready', '', {}, 'fix-typo agent work'],
  ['could not be fetched', 'case "$2" in *upload-pack*) exit 1;; esac', {}, 'fix-typo agent work'],
  ['was deleted', 'case "$2" in *alice*) exit 1;; esac', {}, ''],
  ['is not the default push remote', '', { 'remote.pushDefault': 'origin' }, 'fix-typo agent work'],
  [
    'was pushed past by an earlier launch',
    'case "$2" in *upload-pack*) exit 1;; esac',
    { 'branch.fix-typo.remote': 'origin', 'branch.fix-typo.merge': 'refs/heads/fix-typo' },
    'fix-typo agent work'
  ]
])(
  "never sends a chat agent's plain push to the main repository when the PR's fork %s",
  async (_case, sshGuard, config, inFork) => {
    const { repoPath, worktreePath, git, pushAgentWork } = createForkPullRequestRepo(sshGuard)
    for (const [key, value] of Object.entries(config)) {
      git('config', key, value)
    }

    const store = new Store({ serializedState: '{}' })
    store.addRepo({ id: 'repo', path: repoPath, displayName: 'app', badgeColor: '', addedAt: 0 })
    const worktree = hostWorktreeTarget({
      id: composeWorktreeId('repo', worktreePath),
      hostId: 'local'
    })
    store.setWorktreeMeta(worktree, {
      pushTarget: {
        remoteName: 'pr-alice-app',
        branchName: 'fix-typo',
        localBranchName: 'fix-typo',
        remoteUrl: 'git@github.com:alice/app.git'
      }
    })
    const record = agentSessionRecordFixture({
      sessionId: 'chat',
      location: { workspaceId: worktree.id, workspaceKind: 'git-worktree' }
    })
    const { chatHost } = new OrcaRuntimeService(store).parts
    const launch = composeStructuredLaunch(
      CLAUDE_STRUCTURED_AGENT,
      structuredAgentLaunchSources(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the launch reads only these.
        {
          deps: agentModelCatalogDeps(chatHost['deps'], chatHost['hostOwner']()),
          store: {
            selectWritableRecord: () => ({ kind: 'writable', record }),
            requireWritableRecord: () => record,
            pinLaunchDirectory: async () => record
          },
          environment: {
            resolveBaseEnvironment: async () => ({}),
            resolveAgentEnvironment: async () => ({})
          }
        } as unknown as Parameters<typeof structuredAgentLaunchSources>[0]
      ),
      async () => ({ launch: {}, env: {}, inheritedEnvToDelete: [] })
    )
    await launch({
      identity: {
        sessionId: record.sessionId,
        workspaceId: worktree.id,
        hostId: 'local',
        agent: 'claude',
        providerHandle: null
      },
      spawnToken: 'token'
    })
    // Push without waiting for the remote, which the launch adds in the background.
    expect(await pushAgentWork()).toEqual({ acme: '', alice: inFork })
  }
)

it.skipIf(process.platform === 'win32')(
  'refuses plain pushes while the fork of a PR is unknown, and sends them there once it is found',
  async () => {
    const { repoPath, worktreePath, pushAgentWork } = createForkPullRequestRepo()
    const host = { repo: null, gitOptions: {} }
    recordPullRequestForkLookup(repoPath, 7, { branchName: 'fix-typo', headSha: 'abc' })
    const review = { linkedPR: 7, baseBranch: 'abc' }
    expect(
      [
        { ...review, branchNameOverride: 'fix-typo' },
        review,
        { ...review, branchNameOverride: 'my-own-branch' },
        { linkedPR: 7, baseBranch: 'origin/main' }
      ].map((request) => createsBranchOfUnknownFork(repoPath, request))
    ).toEqual([true, true, false, false])

    await prepareCreatedWorktreePushRoute(
      worktreePath,
      { forkIsUnknown: true, reusesUnlinkedBranch: false },
      host
    )
    expect(await pushAgentWork()).toEqual({ acme: '', alice: '' })

    const pushTarget = {
      remoteName: 'pr-alice-app',
      branchName: 'fix-typo',
      remoteUrl: 'git@github.com:alice/app.git'
    }
    await updateWorktreePushRoute(worktreePath, { linkedPR: 7 }, { linkedPR: 7, pushTarget }, host)
    expect(await pushAgentWork()).toEqual({
      acme: '',
      alice: 'fix-typo agent work\n agent work'
    })
  }
)

/** Answers `glab api` from the given replies, and 404 for anything else. */
function stubGlab(repoPath: string, replies: Record<string, object>): void {
  const cases = Object.entries(replies).map(
    ([path, reply]) => `*' ${path}') echo '${JSON.stringify(reply)}'; exit 0;;`
  )
  const status = 'gitlab.com\\n  ✓ Logged in to gitlab.com as tester (keyring)\\n'
  const script = `case "$*" in 'auth status'*) printf '${status}'; exit 0;;\n${cases.join('\n')}\nesac`
  mkdirSync(join(repoPath, 'bin'), { recursive: true })
  writeFileSync(join(repoPath, 'bin', 'glab'), `#!/bin/sh\n${script}\necho 404 >&2; exit 1\n`, {
    mode: 0o755
  })
  vi.stubEnv('PATH', [join(repoPath, 'bin'), process.env.PATH].join(delimiter))
}

it.skipIf(process.platform === 'win32')(
  "sends plain pushes of a GitLab fork's merge request to its fork, or nowhere while it is unknown",
  async () => {
    const { repoPath, worktreePath, pushAgentWork } = createForkPullRequestRepo(
      '',
      'git@gitlab.com:',
      'team/'
    )
    const host = { repo: null, gitOptions: {} }
    const store = new Store({ serializedState: '{}' })
    store.addRepo({ id: 'repo', path: repoPath, displayName: 'app', badgeColor: '', addedAt: 0 })
    const { workspaces } = new OrcaRuntimeService(store).parts
    const startFromMergeRequest = async () => {
      const mr = { repoSelector: 'id:repo', mrIid: 7, sourceBranch: 'fix-typo' }
      const start = await workspaces.resolveManagedMrBase({ ...mr, isCrossRepository: true })
      if ('error' in start) {
        throw new Error(start.error)
      }
      return start
    }
    const mergeRequest = { source_branch: 'fix-typo', source_project_id: 2, target_project_id: 3 }
    const mergeRequestPath = 'projects/acme%2Fteam%2Fapp/merge_requests/7'

    stubGlab(repoPath, { [mergeRequestPath]: mergeRequest })
    const hidden = await startFromMergeRequest()
    expect(hidden.pushTarget).toBeUndefined()
    await prepareCreatedWorktreePushRoute(
      worktreePath,
      {
        forkIsUnknown: createsBranchOfUnknownFork(repoPath, { linkedGitLabMR: 7, ...hidden }),
        reusesUnlinkedBranch: false
      },
      host
    )
    expect(await pushAgentWork()).toEqual({ acme: '', alice: '' })

    stubGlab(repoPath, {
      [mergeRequestPath]: mergeRequest,
      'projects/2': {
        path_with_namespace: 'alice/team/app',
        ssh_url_to_repo: 'git@gitlab.com:alice/team/app.git',
        http_url_to_repo: 'https://gitlab.com/alice/team/app.git'
      }
    })
    const { pushTarget } = await startFromMergeRequest()
    const linked = { linkedGitLabMR: 7 }
    await updateWorktreePushRoute(worktreePath, linked, { ...linked, pushTarget }, host)
    expect(await pushAgentWork()).toEqual({
      acme: '',
      alice: 'fix-typo agent work\n agent work'
    })

    // Relinked to another merge request whose fork is not known yet.
    await updateWorktreePushRoute(
      worktreePath,
      { ...linked, pushTarget },
      { linkedGitLabMR: 8 },
      host
    )
    expect((await pushAgentWork()).acme).toBe('')
  }
)
