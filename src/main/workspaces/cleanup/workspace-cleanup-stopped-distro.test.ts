import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type * as WorktreeRecords from '../../git/worktrees/catalog/worktree-list-from-records'
import { listWorktreesStrict } from '../../git/worktrees/catalog/worktree-listing'
import { scanWorkspaceCleanup } from './scan/workspace-cleanup-scan'
import { evaluateWorkspaceCleanup } from '#shared/workspace-cleanup/workspace-cleanup-evaluation'
import {
  getDefaultWorkspaceCleanupRules,
  type ResolvedWorkspaceCleanupPolicy
} from '#shared/workspace-cleanup/workspace-cleanup-policy'
import { mergeWorktreeMetaForWrite } from '../../persistence/loading-store/worktree-metadata/worktree-meta-write-normalization'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import type { TaskFolderMemberCheckout } from '#shared/project/task-folder/task-folder-types'
import type * as WslGate from '../../wsl/filesystem/wsl-unc-access-gate'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import type { Repo } from '#shared/repository/repo-types'
import { getFolderWorkspaceInstanceId } from '../catalog/folder-workspace-model'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { materializePlainFolderTaskFolder } from '../../runtime/workspaces/task-folder/plain-folder-task-folder'
import { settledWriteStub } from '../../providers/testing/settled-pty-write-stub'
import type { IPtyProvider } from '../../providers/pty/provider-contract'
import type { BotAutomationIndex } from './scan/workspace-cleanup-bot-holds'
import { deleteCheckedWorkspace } from './workspace-cleanup-checked-deletion'
import type { WorkspaceCleanupWorkspace } from './workspace-cleanup-run-evidence'
import {
  disposeCleanupScenarios,
  git,
  makePR,
  NOW,
  runCleanupScenario
} from './workspace-cleanup-removal-scenario.test-fixture'

const linked = vi.hoisted(
  (): {
    held: false | 'stopped' | 'unconfirmed'
    repoStopped: boolean
    probePath: ((repoPath: string) => false | 'stopped' | 'unconfirmed') | null
  } => ({
    held: false,
    repoStopped: false,
    probePath: null
  })
)

vi.mock('../../wsl/filesystem/wsl-unc-access-gate', async (importOriginal) => {
  const actual = await importOriginal<typeof WslGate>()
  return {
    ...actual,
    blockedWslDistroForPath: async (path: string) =>
      path.includes('stopped') ? { distro: 'Ubuntu', state: 'stopped' } : null,
    assertWslUncPathRunning: async () => {
      if (linked.repoStopped) {
        throw new actual.WslDistroStoppedError('Ubuntu')
      }
    }
  }
})
vi.mock('../../git/worktrees/catalog/worktree-list-from-records', async (importOriginal) => ({
  ...(await importOriginal<typeof WorktreeRecords>()),
  mayWorktreeWorkStartDistro: async (repoPath: string) =>
    linked.probePath ? linked.probePath(repoPath) : linked.held
}))
installRealWorkerThreadChildProcesses()

const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-cleanup-distro-')))
afterEach(() => {
  vi.useRealTimers()
  linked.held = false
  linked.repoStopped = false
  linked.probePath = null
  disposeCleanupScenarios()
  rmSync(root, { recursive: true, force: true })
})

it('looks at nothing in a stopped distro, and still reads the others', async () => {
  const path = join(root, 'repo')
  mkdirSync(path)
  git(path, ['init', '--quiet', '-b', 'main'])
  writeFileSync(join(path, 'file.txt'), 'one')
  git(path, ['add', '.'])
  const author = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com']
  git(path, [...author, 'commit', '--quiet', '-m', 'one'])
  git(path, ['worktree', 'add', '--quiet', '-b', 'stopped', join(root, 'stopped')])
  git(path, ['worktree', 'add', '--quiet', '-b', 'here', join(root, 'here')])
  // Its lock counts as left behind once a look says the folder is gone.
  git(path, ['worktree', 'add', '--quiet', '-b', 'locked', join(root, 'stopped-locked')])
  git(path, ['worktree', 'lock', '--reason', 'initializing', join(root, 'stopped-locked')])
  rmSync(join(root, 'stopped-locked'), { recursive: true })
  git(path, ['worktree', 'add', '--quiet', '-b', 'multi', join(root, 'multi')])
  git(path, ['worktree', 'add', '--quiet', '-b', 'member', join(root, 'stopped-member')])
  const checkout = (relativePath: string, name: string): TaskFolderMemberCheckout => ({
    memberId: name,
    kind: 'git',
    displayName: name,
    sourcePath: path,
    checkoutPath: relativePath === '.' ? join(root, 'multi') : join(root, relativePath),
    relativePath,
    branch: name
  })
  const multiId = `repo-1::${join(root, 'multi')}`
  const multi = mergeWorktreeMetaForWrite(undefined, {
    taskFolderMembers: [checkout('.', 'multi'), checkout('stopped-member', 'member')]
  })
  const repo = { id: 'repo-1', path, displayName: 'Repo', badgeColor: '', addedAt: 0 }
  const store = partialRuntimeStore({
    getProjects: () => [],
    getRepos: () => [repo],
    getRepo: () => repo,
    getWorktreeMeta: () => undefined,
    getWorktreeMetaForHost: (id) => (id === multiId ? multi : undefined),
    getAllWorktreeMeta: () => ({}),
    getSettings: () => ({}),
    getGitHubCache: () => ({ pr: {}, issue: {} })
  })
  const worktreeIds = (await listWorktreesStrict(path))
    .filter((worktree) => !worktree.isMainWorktree)
    .map((worktree) => `${repo.id}::${worktree.path}`)

  const { candidates } = await scanWorkspaceCleanup(store, { worktreeIds })

  const seen = candidates.map(({ branch, git, blockers }) => [
    branch,
    git.clean,
    blockers.includes('wsl-stopped'),
    git.stoppedWslDistro,
    blockers.includes('locked-by-git')
  ])
  expect(seen.toSorted()).toEqual([
    ['here', true, false, undefined, false],
    ['locked', null, true, 'Ubuntu', true],
    ['member', null, true, 'Ubuntu', false],
    ['multi', null, true, 'Ubuntu', false],
    ['stopped', null, true, 'Ubuntu', false]
  ])
  const policy: ResolvedWorkspaceCleanupPolicy = {
    source: 'global',
    inactiveActionSupported: true,
    rules: {
      ...getDefaultWorkspaceCleanupRules(),
      inactive: { enabled: true, afterDays: 30, action: 'delete' }
    }
  }
  const stopped = candidates.find(({ branch }) => branch === 'stopped')!
  const unconfirmed = { ...stopped, git: { ...stopped.git, stoppedWslDistro: undefined } }
  const afterDays = stopped.lastActivityAt + 31 * 24 * 60 * 60 * 1000
  expect(
    [stopped, unconfirmed].map((row) => evaluateWorkspaceCleanup(row, policy, afterDays))
  ).toEqual([
    { action: 'keep', cause: 'wsl-stopped', reason: 'inactive' },
    { action: 'keep', cause: 'git-unknown', reason: 'inactive' }
  ])
})

it.each([
  ['stopped', 'wsl-stopped'],
  ['unconfirmed', 'git-unknown']
] as const)('leaves a removal nobody asked for while a distro is %s', async (held, keepCause) => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  linked.held = held
  const scenario = { pr: makePR({ state: 'merged' }) }
  const waiting = await runCleanupScenario({ ...scenario, branch: 'bot/hourly', trigger: 'hourly' })
  expect(waiting.outcome).toMatchObject({ outcome: 'kept', keepCause })
  const asked = await runCleanupScenario({ ...scenario, branch: 'bot/clicked', trigger: 'run-now' })
  expect(asked.outcome.outcome).toBe('removed')
})

it('names the reason for a project stored inside a stopped distro', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  linked.repoStopped = true
  const { outcome } = await runCleanupScenario({
    pr: makePR({ state: 'merged' }),
    branch: 'inside',
    trigger: 'hourly',
    lastActivityAt: NOW - 31 * 24 * 60 * 60 * 1000,
    rules: {
      ...getDefaultWorkspaceCleanupRules(),
      inactive: { enabled: true, afterDays: 30, action: 'delete' }
    }
  })
  expect(outcome).toMatchObject({ outcome: 'kept', keepCause: 'wsl-stopped' })
})

it('checks non-Git folder roots with the filesystem distro guard and reserves the Git-record probe for Git members', async () => {
  const folderRoot = join(root, 'folder-project')
  const taskWorkspacesRoot = join(root, 'workspaces')
  const repoAPath = join(folderRoot, 'repo-a')
  mkdirSync(repoAPath, { recursive: true })
  mkdirSync(taskWorkspacesRoot, { recursive: true })
  git(repoAPath, ['init', '--quiet', '-b', 'main'])
  writeFileSync(join(repoAPath, 'file.txt'), 'base\n')
  git(repoAPath, ['add', '.'])
  const author = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com']
  git(repoAPath, [...author, 'commit', '--quiet', '-m', 'init'])

  const folderRepo: Repo = {
    id: 'folder-1',
    kind: 'folder',
    path: folderRoot,
    displayName: 'Multi-Repo Folder',
    badgeColor: '#000',
    addedAt: 1
  }
  const repoA: Repo = {
    id: 'repo-a',
    kind: 'git',
    path: repoAPath,
    displayName: 'repo-a',
    badgeColor: '#000',
    addedAt: 1
  }
  const taskRootPath = join(root, 'workspaces', 'task-1')
  const materialized = await materializePlainFolderTaskFolder({
    plan: {
      projectId: 'proj-folder-1',
      anchor: {
        memberId: 'member-root',
        displayName: 'Multi-Repo Folder',
        kind: 'folder',
        sourcePath: folderRoot,
        repoId: folderRepo.id,
        segment: 'root'
      },
      companions: [
        {
          memberId: 'member-a',
          displayName: 'repo-a',
          kind: 'git',
          sourcePath: repoAPath,
          repoId: repoA.id,
          defaultRemote: '',
          defaultBaseBranch: 'main',
          segment: 'repo-a'
        }
      ]
    },
    taskRootPath,
    branchName: 'feat/task-1'
  })
  const taskRoot = materialized.taskFolderRoot
  const worktreeId = getFolderWorkspaceInstanceId(
    folderRepo,
    '11111111-1111-4111-8111-111111111111'
  )
  const meta = mergeWorktreeMetaForWrite(undefined, {
    displayName: 'task-1',
    projectId: 'proj-folder-1',
    taskFolderId: materialized.taskFolderId,
    taskFolderRoot: taskRoot,
    taskFolderMembers: materialized.members,
    lastActivityAt: NOW - 2 * 60 * 60 * 1000,
    createdAt: NOW - 2 * 60 * 60 * 1000
  })
  const repos = [folderRepo, repoA]
  const metaById: Record<string, typeof meta> = { [worktreeId]: meta }
  const store = partialRuntimeStore({
    getProjects: () => [],
    getProjectHostSetups: () => [],
    getProjectGroups: () => [],
    getFolderWorkspaces: () => [],
    getBots: () => [],
    getAllWorkspaceLineage: () => ({}),
    getRepos: () => repos,
    getRepo: (id) => repos.find((r) => r.id === id),
    getRepoForHost: (id) => repos.find((r) => r.id === id),
    getRepoRegistrations: (id) => repos.filter((r) => r.id === id),
    getWorktreeMeta: (id) => metaById[id],
    getWorktreeMetaForHost: (id) => metaById[id],
    peekWorktreeMetaForHost: (id) => metaById[id],
    getAllWorktreeMeta: () => ({ ...metaById }),
    getAllWorktreeMetaForHost: () => ({ ...metaById }),
    getAllWorktreeLineage: () => ({}),
    getAllCrossStoreWorkspaceLineage: () => ({}),
    setWorktreeMeta: (target, updates) => {
      const id = typeof target === 'string' ? target : target.id
      metaById[id] = mergeWorktreeMetaForWrite(metaById[id], updates)
      return metaById[id]
    },
    removeWorktreeMeta: (target) => {
      delete metaById[typeof target === 'string' ? target : target.id]
    },
    getWorkspaceSession: () => getDefaultWorkspaceSession(),
    getSettings: () => ({}),
    getGitHubCache: () => ({ pr: {}, issue: {} }),
    getProfileStorageDirectory: () => root
  })
  installFakeAppEnvironment({ getPath: () => root })
  const noopUnsub = () => () => {}
  const provider: IPtyProvider = {
    spawn: async () => {
      throw new Error('unused')
    },
    attach: async () => {},
    write: () => true,
    writeWithSettlement: settledWriteStub(),
    resize: () => {},
    shutdown: async () => {},
    sendSignal: async () => {},
    getCwd: async () => '',
    getInitialCwd: async () => '',
    clearBuffer: async () => {},
    resetInputModes: async () => {},
    acknowledgeDataEvent: () => {},
    hasChildProcesses: async () => false,
    getForegroundProcess: async () => 'zsh',
    serialize: async () => '',
    revive: async () => {},
    listProcesses: async () => [],
    getDefaultShell: async () => '/bin/zsh',
    getProfiles: async () => [],
    onData: noopUnsub,
    onReplay: noopUnsub,
    onExit: noopUnsub
  }
  const runtime = new OrcaRuntimeService(store, undefined, {
    getLocalProvider: () => provider,
    getAgentStatusSnapshot: () => []
  })
  runtime.parts.ptyHost.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => 'zsh',
    listProcesses: async () => []
  })

  const probedPaths: string[] = []
  linked.probePath = (repoPath: string) => {
    probedPaths.push(repoPath)
    // Simulate native Windows with a stopped distro: non-Git folder roots fail Git-record probing.
    return repoPath === folderRoot || repoPath === taskRoot ? 'unconfirmed' : false
  }

  const workspace: WorkspaceCleanupWorkspace = {
    repo: folderRepo,
    ref: {
      worktreeId,
      repoId: folderRepo.id,
      repoName: folderRepo.displayName,
      displayName: 'task-1',
      branch: 'feat/task-1',
      path: taskRoot,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    },
    policy: {
      source: 'global',
      inactiveActionSupported: true,
      rules: {
        ...getDefaultWorkspaceCleanupRules(),
        merged: { enabled: true }
      }
    },
    input: {
      reasons: ['merged'],
      blockers: [],
      lastActivityAt: NOW - 2 * 60 * 60 * 1000,
      git: { clean: true, upstreamAhead: 0, upstreamBehind: 0, checkedAt: NOW }
    },
    paneAgentStates: new Map(),
    removing: false,
    identity: `${LOCAL_EXECUTION_HOST_ID}::${worktreeId}`,
    folderSiblings: [],
    localFolderKey: null,
    findPairedHeldFolders: async () => new Set(),
    readPairedFolderChildren: async () => ({ complete: true, children: [] })
  }

  const readAutomationIndex = (): BotAutomationIndex => ({
    status: 'ok',
    automationsById: new Map(),
    getRun: () => undefined,
    readRun: () => ({ status: 'ok', run: undefined }),
    recurringTargetWorktreeIds: new Set<string>(),
    recurringBotTargetWorktreeIds: new Set<string>()
  })

  const outcome = await deleteCheckedWorkspace({
    runtime,
    store,
    workspace,
    recheck: { action: 'delete', reason: 'merged' },
    readAutomationIndex,
    now: () => NOW,
    unattended: true
  })

  expect(outcome).toEqual({ outcome: 'removed', reason: 'merged' })
  expect(probedPaths).toEqual([repoAPath])

  // Verify a folder workspace rooted inside a stopped WSL distro is still kept with wsl-stopped.
  const stoppedTaskRoot = join(root, 'stopped-task-folder')
  const stoppedOutcome = await deleteCheckedWorkspace({
    runtime,
    store,
    workspace: {
      ...workspace,
      ref: { ...workspace.ref, path: stoppedTaskRoot }
    },
    recheck: { action: 'delete', reason: 'merged' },
    readAutomationIndex,
    now: () => NOW,
    unattended: true
  })
  expect(stoppedOutcome).toMatchObject({
    outcome: 'kept',
    keepCause: 'wsl-stopped',
    keptOnRecheck: true
  })
})
