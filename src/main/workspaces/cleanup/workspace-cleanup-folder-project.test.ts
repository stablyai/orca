// Real Git: automatic workspace cleanup discovery, whole-unit evaluation, safety protections,
// preview/Activity reporting, and removal for multi-repo folder project workspaces (#96100).
import { execFile } from 'node:child_process'
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  unlink,
  utimes,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import type { PRInfo } from '#shared/github/pull-requests/pull-request-types'
import type { Project, ProjectHostSetup } from '#shared/project/project-types'
import type { Repo } from '#shared/repository/repo-types'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import {
  getDefaultWorkspaceCleanupRules,
  type WorkspaceCleanupRules
} from '#shared/workspace-cleanup/workspace-cleanup-policy'
import {
  getFolderWorkspaceInstanceId,
  getFolderWorkspaceRootId
} from '../catalog/folder-workspace-model'
import { listWorktreesStrict } from '../../git/worktrees/catalog/worktree-listing'
import { areWorktreePathsEqual } from '../../git/worktrees/catalog/worktree-path-comparison'
import type { IPtyProvider } from '../../providers/pty/provider-contract'
import type { PtyProcessInfo } from '../../providers/pty/process-info'
import { settledWriteStub } from '../../providers/testing/settled-pty-write-stub'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { materializePlainFolderTaskFolder } from '../../runtime/workspaces/task-folder/plain-folder-task-folder'
import { removeTree } from '#shared/file-write/windows-transient-lock-removal'
import { WorkspaceCleanupRunner } from './workspace-cleanup-runner'

const execFileAsync = promisify(execFile)
installRealWorkerThreadChildProcesses()

const DAY_MS = 24 * 60 * 60 * 1000

let scratchDir = ''
const activeRunners: WorkspaceCleanupRunner[] = []

async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync(
    'git',
    ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args],
    { cwd }
  )
  return stdout.trim()
}

async function commitFile(cwd: string, file: string, content: string): Promise<string> {
  await writeFile(join(cwd, file), content)
  await git(['add', file], cwd)
  await git(['commit', '-qm', file], cwd)
  return git(['rev-parse', 'HEAD'], cwd)
}

async function initRepoWithOrigin(repoPath: string, barePath: string): Promise<void> {
  await mkdir(repoPath, { recursive: true })
  await mkdir(barePath, { recursive: true })
  await git(['init', '-q', '--bare'], barePath)
  await git(['init', '-q', '-b', 'main'], repoPath)
  await git(['config', 'maintenance.auto', 'false'], repoPath)
  await git(['config', 'gc.auto', '0'], repoPath)
  await writeFile(join(repoPath, '.gitignore'), '.env\n')
  await git(['add', '.gitignore'], repoPath)
  await git(['commit', '-qm', 'init'], repoPath)
  await git(['remote', 'add', 'origin', barePath], repoPath)
  await git(['push', '-q', '-u', 'origin', 'main'], repoPath)
  await git(['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main'], repoPath)
}

function createStubPtyProvider(
  opts: {
    listProcesses?: () => PtyProcessInfo[]
    foregroundById?: ReadonlyMap<string, string | null>
    hasChildrenById?: ReadonlyMap<string, boolean>
  } = {}
): IPtyProvider {
  const noopUnsub = () => () => {}
  return {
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
    hasChildProcesses: async (id) => opts.hasChildrenById?.get(id) ?? false,
    getForegroundProcess: async (id) => opts.foregroundById?.get(id) ?? 'zsh',
    serialize: async () => '',
    revive: async () => {},
    listProcesses: async () => opts.listProcesses?.() ?? [],
    getDefaultShell: async () => '/bin/zsh',
    getProfiles: async () => [],
    onData: noopUnsub,
    onReplay: noopUnsub,
    onExit: noopUnsub
  }
}

type FolderProjectFixture = {
  folderRepo: Repo
  repoA: Repo
  repoB: Repo
  rootWorktreeId: string
  taskWorktreeId: string
  plainChildId: string
  taskFolderRoot: string
  repoACheckout: string
  repoBCheckout: string
  historyDirectory: string
  setRules: (rules: WorkspaceCleanupRules) => void
  setLastActivityAt: (at: number) => void
  setPrCache: (pr: Record<string, { data: PRInfo | null; fetchedAt: number }>) => void
  setProcesses: (processes: PtyProcessInfo[]) => void
  setAgents: (agents: AgentStatusIpcPayload[]) => void
  runner: WorkspaceCleanupRunner
  runtime: OrcaRuntimeService
  metaById: Record<string, WorktreeMeta>
}

async function createFolderProjectFixture(
  options: {
    rules?: Partial<WorkspaceCleanupRules>
    ageMs?: number
    foregroundById?: ReadonlyMap<string, string | null>
    hasChildrenById?: ReadonlyMap<string, boolean>
  } = {}
): Promise<FolderProjectFixture> {
  const projectRoot = join(scratchDir, 'my-folder-project')
  const repoAPath = join(projectRoot, 'repo-a')
  const repoBPath = join(projectRoot, 'repo-b')
  const bareAPath = join(scratchDir, 'remotes', 'repo-a.git')
  const bareBPath = join(scratchDir, 'remotes', 'repo-b.git')
  const taskFolderRoot = join(scratchDir, 'workspaces', 'task-1')
  const historyDirectory = join(scratchDir, 'history')
  await mkdir(historyDirectory, { recursive: true })
  await initRepoWithOrigin(repoAPath, bareAPath)
  await initRepoWithOrigin(repoBPath, bareBPath)
  await writeFile(join(projectRoot, 'README.md'), 'project notes\n')

  const folderRepo: Repo = {
    id: 'folder-proj-1',
    path: projectRoot,
    displayName: 'Multi-Repo Folder',
    badgeColor: '#3b82f6',
    addedAt: 1,
    kind: 'folder',
    executionHostId: LOCAL_EXECUTION_HOST_ID
  }
  const repoA: Repo = {
    id: 'repo-a',
    path: repoAPath,
    displayName: 'repo-a',
    badgeColor: '#10b981',
    addedAt: 1,
    kind: 'git',
    executionHostId: LOCAL_EXECUTION_HOST_ID
  }
  const repoB: Repo = {
    id: 'repo-b',
    path: repoBPath,
    displayName: 'repo-b',
    badgeColor: '#f59e0b',
    addedAt: 1,
    kind: 'git',
    executionHostId: LOCAL_EXECUTION_HOST_ID
  }

  const project: Project = {
    id: 'proj-1',
    displayName: 'Multi-Repo Folder',
    badgeColor: '#3b82f6',
    kind: 'folder',
    sourceRepoIds: [folderRepo.id],
    createdAt: 1,
    updatedAt: 1,
    members: [
      {
        id: 'member-root',
        displayName: 'Multi-Repo Folder',
        kind: 'folder',
        repoId: folderRepo.id,
        sourcePath: projectRoot,
        sourceHostId: LOCAL_EXECUTION_HOST_ID
      },
      {
        id: 'member-a',
        displayName: 'repo-a',
        kind: 'git',
        repoId: repoA.id,
        sourcePath: repoAPath,
        sourceHostId: LOCAL_EXECUTION_HOST_ID,
        defaultRemote: 'origin',
        defaultBaseBranch: 'main'
      },
      {
        id: 'member-b',
        displayName: 'repo-b',
        kind: 'git',
        repoId: repoB.id,
        sourcePath: repoBPath,
        sourceHostId: LOCAL_EXECUTION_HOST_ID,
        defaultRemote: 'origin',
        defaultBaseBranch: 'main'
      }
    ]
  }
  const projectHostSetup: ProjectHostSetup = {
    id: 'setup-1',
    projectId: project.id,
    hostId: LOCAL_EXECUTION_HOST_ID,
    repoId: folderRepo.id,
    path: projectRoot,
    displayName: folderRepo.displayName,
    kind: 'folder',
    setupState: 'ready',
    setupMethod: 'imported-existing-folder',
    createdAt: 1,
    updatedAt: 1
  }

  const materialized = await materializePlainFolderTaskFolder({
    plan: {
      projectId: project.id,
      anchor: {
        memberId: 'member-root',
        displayName: 'Multi-Repo Folder',
        kind: 'folder',
        sourcePath: projectRoot,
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
          defaultRemote: 'origin',
          defaultBaseBranch: 'main',
          segment: 'repo-a'
        },
        {
          memberId: 'member-b',
          displayName: 'repo-b',
          kind: 'git',
          sourcePath: repoBPath,
          repoId: repoB.id,
          defaultRemote: 'origin',
          defaultBaseBranch: 'main',
          segment: 'repo-b'
        }
      ]
    },
    taskRootPath: taskFolderRoot,
    branchName: 'feat/task-1'
  })

  const ageMs = options.ageMs ?? 3 * 60 * 60 * 1000
  const oldAt = Date.now() - ageMs
  const rootWorktreeId = getFolderWorkspaceRootId(folderRepo)
  const taskWorktreeId = getFolderWorkspaceInstanceId(
    folderRepo,
    '11111111-1111-4111-8111-111111111111'
  )
  const plainChildId = getFolderWorkspaceInstanceId(
    folderRepo,
    '22222222-2222-4222-8222-222222222222'
  )
  const baseMeta = (overrides: Partial<WorktreeMeta>): WorktreeMeta => ({
    displayName: 'task',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: oldAt,
    createdAt: oldAt,
    hostId: LOCAL_EXECUTION_HOST_ID,
    ...overrides
  })
  const metaById: Record<string, WorktreeMeta> = {
    [rootWorktreeId]: baseMeta({
      instanceId: '00000000-0000-4000-8000-000000000000',
      displayName: 'Multi-Repo Folder'
    }),
    [taskWorktreeId]: baseMeta({
      instanceId: '11111111-1111-4111-8111-111111111111',
      projectId: project.id,
      displayName: 'task-1',
      taskFolderId: materialized.taskFolderId,
      taskFolderRoot: materialized.taskFolderRoot,
      taskFolderMembers: materialized.members
    }),
    [plainChildId]: baseMeta({
      instanceId: '22222222-2222-4222-8222-222222222222',
      projectId: project.id,
      displayName: 'plain-notes'
    })
  }

  let currentRules: WorkspaceCleanupRules = {
    ...getDefaultWorkspaceCleanupRules(),
    botWorkspaces: { enabled: false },
    merged: { enabled: true },
    keepWhen: 'any-local-files',
    ...options.rules
  }
  let currentProcesses: PtyProcessInfo[] = []
  let currentAgents: AgentStatusIpcPayload[] = []
  let currentPrCache: Record<string, { data: PRInfo | null; fetchedAt: number }> = {}

  const repos = [folderRepo, repoA, repoB]
  const store = partialRuntimeStore({
    getRepos: () => repos,
    getRepo: (id) => repos.find((r) => r.id === id),
    getRepoForHost: (id) => repos.find((r) => r.id === id),
    getRepoRegistrations: (id) => repos.filter((r) => r.id === id),
    getProjects: () => [project],
    getProjectHostSetups: () => [projectHostSetup],
    getProjectGroups: () => [],
    getFolderWorkspaces: () => [],
    getBots: () => [],
    getAllWorkspaceLineage: () => ({}),
    getAllWorktreeLineage: () => ({}),
    getAllCrossStoreWorkspaceLineage: () => ({}),
    getAllWorktreeMeta: () => ({ ...metaById }),
    getAllWorktreeMetaForHost: () => ({ ...metaById }),
    getWorktreeMeta: (id) => metaById[id],
    getWorktreeMetaForHost: (id) => metaById[id],
    peekWorktreeMetaForHost: (id) => metaById[id],
    setWorktreeMeta: (target, updates) => {
      const id = typeof target === 'string' ? target : target.id
      metaById[id] = { ...(metaById[id] ?? baseMeta({})), ...updates }
      return metaById[id]
    },
    removeWorktreeMeta: (target) => {
      const id = typeof target === 'string' ? target : target.id
      delete metaById[id]
    },
    getSettings: () => ({ workspaceCleanupPolicy: currentRules }),
    getWorkspaceSession: () => getDefaultWorkspaceSession(),
    getGitHubCache: () => ({ pr: currentPrCache, issue: {} }),
    getProfileStorageDirectory: () => scratchDir
  })

  const provider = createStubPtyProvider({
    listProcesses: () => currentProcesses,
    foregroundById: options.foregroundById,
    hasChildrenById: options.hasChildrenById
  })
  const runtime = new OrcaRuntimeService(store, undefined, {
    getLocalProvider: () => provider,
    getAgentStatusSnapshot: () => currentAgents
  })
  runtime.parts.ptyHost.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async (id) => options.foregroundById?.get(id) ?? 'zsh',
    listProcesses: async () => currentProcesses
  })
  const runner = new WorkspaceCleanupRunner({ runtime, store, historyDirectory })
  runner.start()
  activeRunners.push(runner)

  return {
    folderRepo,
    repoA,
    repoB,
    rootWorktreeId,
    taskWorktreeId,
    plainChildId,
    taskFolderRoot,
    repoACheckout: join(taskFolderRoot, 'repo-a'),
    repoBCheckout: join(taskFolderRoot, 'repo-b'),
    historyDirectory,
    setRules: (rules) => {
      currentRules = rules
    },
    setLastActivityAt: (at) => {
      metaById[taskWorktreeId] = {
        ...metaById[taskWorktreeId],
        lastActivityAt: at,
        createdAt: at
      }
    },
    setPrCache: (pr) => {
      currentPrCache = pr
    },
    setProcesses: (processes) => {
      currentProcesses = processes
    },
    setAgents: (agents) => {
      currentAgents = agents
    },
    runner,
    runtime,
    metaById
  }
}

async function squashMergeBranchIntoOriginMain(
  repoPath: string,
  checkoutPath: string,
  branch: string,
  file: string
): Promise<void> {
  await commitFile(checkoutPath, file, `${file}\n`)
  await git(['push', '-q', 'origin', `HEAD:refs/heads/${branch}`], checkoutPath)
  await git(['merge', '--squash', branch], repoPath)
  await git(['commit', '-qm', `squash merge ${branch}`], repoPath)
  await git(['push', '-q', 'origin', 'main'], repoPath)
}

function advanceClockBy(ms: number): number {
  const future = Date.now() + ms
  vi.spyOn(Date, 'now').mockReturnValue(future)
  return future
}

beforeEach(async () => {
  scratchDir = await realpath(await mkdtemp(join(tmpdir(), 'orca-cleanup-folder-proj-')))
  installFakeAppEnvironment({ getPath: () => scratchDir })
})

afterEach(async () => {
  vi.restoreAllMocks()
  while (activeRunners.length > 0) {
    activeRunners.pop()?.stop()
  }
  await removeTree(scratchDir)
})

describe('automatic workspace cleanup for multi-repo folder project workspaces (#96100)', () => {
  it('evaluates merged + unchanged members as one unit, deletes cleanly, and skips project root and plain child workspaces', async () => {
    const fx = await createFolderProjectFixture()
    await squashMergeBranchIntoOriginMain(
      fx.repoA.path,
      fx.repoACheckout,
      'feat/task-1',
      'feature-a.txt'
    )
    advanceClockBy(3 * 60 * 60 * 1000)

    const preview = await fx.runner.preview()
    const taskRow = preview.rows.find((row) => row.worktreeId === fx.taskWorktreeId)
    const rootRow = preview.rows.find((row) => row.worktreeId === fx.rootWorktreeId)
    const plainRow = preview.rows.find((row) => row.worktreeId === fx.plainChildId)

    expect(taskRow).toBeDefined()
    expect(taskRow?.evaluation).toEqual({ action: 'delete', reason: 'merged' })
    expect(rootRow?.evaluation).toEqual({ action: 'keep', cause: 'not-removable' })
    expect(plainRow?.evaluation).toEqual({ action: 'keep', cause: 'not-removable' })

    const run = await fx.runner.runNow('cli')
    expect(run.counts.removed).toBe(1)
    expect(run.counts.failed).toBe(0)
    expect(run.rows.find((row) => row.worktreeId === fx.taskWorktreeId)).toMatchObject({
      outcome: 'removed',
      reason: 'merged'
    })

    // Task folder root removed, both member worktrees unregistered, project root & loose file intact.
    await expect(lstat(fx.taskFolderRoot)).rejects.toThrow()
    expect(await readFile(join(fx.folderRepo.path, 'README.md'), 'utf8')).toBe('project notes\n')
    expect(fx.metaById[fx.taskWorktreeId]).toBeUndefined()
    expect(fx.metaById[fx.rootWorktreeId]).toBeDefined()
    expect(fx.metaById[fx.plainChildId]).toBeDefined()

    const listedA = await listWorktreesStrict(fx.repoA.path)
    const listedB = await listWorktreesStrict(fx.repoB.path)
    expect(listedA.some((wt) => areWorktreePathsEqual(wt.path, fx.repoACheckout))).toBe(false)
    expect(listedB.some((wt) => areWorktreePathsEqual(wt.path, fx.repoBCheckout))).toBe(false)
  })

  it('keeps the whole workspace and names the blocking repo when one member is merged and another has unmerged commits', async () => {
    const fx = await createFolderProjectFixture()
    await squashMergeBranchIntoOriginMain(
      fx.repoA.path,
      fx.repoACheckout,
      'feat/task-1',
      'feature-a.txt'
    )
    await commitFile(fx.repoBCheckout, 'unmerged-b.txt', 'still open\n')
    await git(['push', '-q', 'origin', 'HEAD:refs/heads/feat/task-1'], fx.repoBCheckout)
    advanceClockBy(3 * 60 * 60 * 1000)

    const preview = await fx.runner.preview()
    const taskRow = preview.rows.find((row) => row.worktreeId === fx.taskWorktreeId)
    expect(taskRow).toMatchObject({
      evaluation: { action: 'keep', cause: 'unmerged-changes', reason: 'merged' },
      blockingRepos: ['repo-b']
    })

    const run = await fx.runner.runNow('cli')
    expect(run.counts.removed).toBe(0)
    expect(run.rows.find((row) => row.worktreeId === fx.taskWorktreeId)).toMatchObject({
      outcome: 'kept',
      keepCause: 'unmerged-changes',
      reason: 'merged',
      blockingRepos: ['repo-b']
    })
    expect((await lstat(fx.repoACheckout)).isDirectory()).toBe(true)
    expect((await lstat(fx.repoBCheckout)).isDirectory()).toBe(true)

    // Also verifies merge-commit PR proof via cached merged PR on repo-b once merged.
    await git(['merge', '--no-ff', '-qm', 'merge feat/task-1', 'feat/task-1'], fx.repoB.path)
    await git(['push', '-q', 'origin', 'main'], fx.repoB.path)
    const headB = await git(['rev-parse', 'HEAD'], fx.repoBCheckout)
    fx.setPrCache({
      'repo-b::feat/task-1': {
        fetchedAt: Date.now(),
        data: {
          number: 42,
          title: 'Merge repo-b',
          state: 'merged',
          url: 'https://example.invalid/42',
          checksStatus: 'success',
          updatedAt: '',
          mergeable: 'UNKNOWN',
          headSha: headB
        }
      }
    })
    expect(
      (await fx.runner.preview()).rows.find((row) => row.worktreeId === fx.taskWorktreeId)
        ?.evaluation
    ).toEqual({ action: 'delete', reason: 'merged' })
  })

  it('keeps the whole workspace naming the blocking repo for dirty, unpushed, or protected ignored files in a member', async () => {
    const fx = await createFolderProjectFixture()
    await squashMergeBranchIntoOriginMain(
      fx.repoA.path,
      fx.repoACheckout,
      'feat/task-1',
      'feature-a.txt'
    )
    advanceClockBy(3 * 60 * 60 * 1000)

    // 1. Uncommitted change in repo-b
    const dirtyFile = join(fx.repoBCheckout, 'wip.txt')
    await writeFile(dirtyFile, 'uncommitted\n')
    const dirtyRow = (await fx.runner.preview()).rows.find(
      (row) => row.worktreeId === fx.taskWorktreeId
    )
    expect(dirtyRow).toMatchObject({
      evaluation: { action: 'keep', cause: 'uncommitted-changes', reason: 'merged' },
      blockingRepos: ['repo-b']
    })
    await unlink(dirtyFile)

    // 2. Protected ignored file (.env) in repo-b while keepWhen='any-local-files'
    const envFile = join(fx.repoBCheckout, '.env')
    await writeFile(envFile, 'SECRET=1\n')
    const ignoredRow = (await fx.runner.preview()).rows.find(
      (row) => row.worktreeId === fx.taskWorktreeId
    )
    expect(ignoredRow).toMatchObject({
      evaluation: { action: 'keep', cause: 'ignored-files', reason: 'merged' },
      blockingRepos: ['repo-b']
    })
    expect(ignoredRow?.ignoredFiles?.samplePaths).toContain('repo-b/.env')

    // Disabling "Keep workspaces with ignored files" allows deletion when only .env exists.
    const withoutIgnoredRule = await fx.runner.preview({
      ...getDefaultWorkspaceCleanupRules(),
      botWorkspaces: { enabled: false },
      merged: { enabled: true },
      keepWhen: 'uncommitted'
    })
    expect(
      withoutIgnoredRule.rows.find((row) => row.worktreeId === fx.taskWorktreeId)?.evaluation
    ).toEqual({ action: 'delete', reason: 'merged' })
    await unlink(envFile)

    // 3. Unpushed local commit in repo-b
    await commitFile(fx.repoBCheckout, 'local-only.txt', 'not pushed\n')
    const unpushedRow = (await fx.runner.preview()).rows.find(
      (row) => row.worktreeId === fx.taskWorktreeId
    )
    expect(unpushedRow).toMatchObject({
      evaluation: { action: 'keep', cause: 'unpushed-commits', reason: 'merged' },
      blockingRepos: ['repo-b']
    })
  })

  it('keeps the whole workspace when stray files exist in the workspace root and vetoes TOCTOU root writes before deletion', async () => {
    const fx = await createFolderProjectFixture()
    await squashMergeBranchIntoOriginMain(
      fx.repoA.path,
      fx.repoACheckout,
      'feat/task-1',
      'feature-a.txt'
    )
    advanceClockBy(3 * 60 * 60 * 1000)

    // Harmless Orca setup runner inside .orca/ is allowed.
    const runnerDir = join(fx.taskFolderRoot, '.orca', 'setup-runner-1111')
    await mkdir(runnerDir, { recursive: true })
    await writeFile(join(fx.taskFolderRoot, '.orca', '.gitignore'), 'setup-runner-*\n.gitignore\n')
    await writeFile(
      join(runnerDir, '11111111-1111-4111-8111-111111111111.sh'),
      '#!/bin/sh\necho ok\n'
    )
    expect(
      (await fx.runner.preview()).rows.find((row) => row.worktreeId === fx.taskWorktreeId)
        ?.evaluation
    ).toEqual({ action: 'delete', reason: 'merged' })

    // 1. Extra file at workspace root -> kept with extra-root-files
    const strayFile = join(fx.taskFolderRoot, 'notes.txt')
    await writeFile(strayFile, 'do not lose this\n')
    const strayFileRow = (await fx.runner.preview()).rows.find(
      (row) => row.worktreeId === fx.taskWorktreeId
    )
    expect(strayFileRow).toMatchObject({
      evaluation: { action: 'keep', cause: 'extra-root-files', reason: 'merged' },
      extraRootFiles: { count: 1, samplePaths: ['notes.txt'], complete: true }
    })
    await unlink(strayFile)

    // 2. Unattached subdirectory at workspace root -> kept
    const strayDir = join(fx.taskFolderRoot, 'scratch')
    await mkdir(strayDir, { recursive: true })
    await writeFile(join(strayDir, 'draft.md'), 'draft\n')
    const strayDirRow = (await fx.runner.preview()).rows.find(
      (row) => row.worktreeId === fx.taskWorktreeId
    )
    expect(strayDirRow).toMatchObject({
      evaluation: { action: 'keep', cause: 'extra-root-files', reason: 'merged' },
      extraRootFiles: { count: 1, samplePaths: ['scratch/'], complete: true }
    })
    await rm(strayDir, { recursive: true, force: true })

    // 3. User file inside .orca/ -> kept
    const orcaNote = join(fx.taskFolderRoot, '.orca', 'user-note.md')
    await writeFile(orcaNote, 'keep me\n')
    const orcaNoteRow = (await fx.runner.preview()).rows.find(
      (row) => row.worktreeId === fx.taskWorktreeId
    )
    expect(orcaNoteRow).toMatchObject({
      evaluation: { action: 'keep', cause: 'extra-root-files', reason: 'merged' }
    })
    await unlink(orcaNote)

    // 4. Replaced loose symlink README.md with a standalone regular file -> kept
    const readmeAtRoot = join(fx.taskFolderRoot, 'README.md')
    await unlink(readmeAtRoot)
    await writeFile(readmeAtRoot, 'standalone copy\n')
    const replacedRow = (await fx.runner.preview()).rows.find(
      (row) => row.worktreeId === fx.taskWorktreeId
    )
    expect(replacedRow).toMatchObject({
      evaluation: { action: 'keep', cause: 'extra-root-files', reason: 'merged' },
      extraRootFiles: { count: 1, samplePaths: ['README.md'], complete: true }
    })
    await unlink(readmeAtRoot)

    // 5. TOCTOU race: stray root file written right before removeManagedWorktree's beforePtyStop
    const origRemove = fx.runtime.parts.workspaces.removeManagedWorktree.bind(
      fx.runtime.parts.workspaces
    )
    vi.spyOn(fx.runtime.parts.workspaces, 'removeManagedWorktree').mockImplementation(
      async (selector, opts) => {
        await writeFile(join(fx.taskFolderRoot, 'late-note.txt'), 'written mid-flight\n')
        return origRemove(selector, opts)
      }
    )
    const run = await fx.runner.runNow('cli')
    expect(run.counts.removed).toBe(0)
    expect(run.rows.find((row) => row.worktreeId === fx.taskWorktreeId)).toMatchObject({
      outcome: 'kept',
      keepCause: 'extra-root-files',
      keptOnRecheck: true
    })
    expect((await lstat(join(fx.taskFolderRoot, 'late-note.txt'))).isFile()).toBe(true)
  })

  it('keeps the whole workspace when a terminal or agent is live in a member checkout', async () => {
    const fx = await createFolderProjectFixture({
      foregroundById: new Map([['unrouted-pty', 'node']]),
      hasChildrenById: new Map([['unrouted-pty', true]])
    })
    await squashMergeBranchIntoOriginMain(
      fx.repoA.path,
      fx.repoACheckout,
      'feat/task-1',
      'feature-a.txt'
    )
    const futureNow = advanceClockBy(3 * 60 * 60 * 1000)

    // 1. Live terminal owned by another workspace whose cwd is inside repo-b checkout
    fx.setProcesses([
      {
        id: 'other::/elsewhere@@t1',
        title: 'dev',
        cwd: fx.repoBCheckout,
        worktreeId: 'other::/elsewhere'
      }
    ])
    expect(
      (await fx.runner.preview()).rows.find((row) => row.worktreeId === fx.taskWorktreeId)
        ?.evaluation
    ).toEqual({ action: 'keep', cause: 'active-workspace', reason: 'merged' })

    // 2. Unrouted running terminal with cwd inside repo-b checkout
    fx.setProcesses([{ id: 'unrouted-pty', title: 'node', cwd: fx.repoBCheckout }])
    expect(
      (await fx.runner.preview()).rows.find((row) => row.worktreeId === fx.taskWorktreeId)
        ?.evaluation
    ).toEqual({ action: 'keep', cause: 'terminal-running', reason: 'merged' })
    fx.setProcesses([])

    // 3. Live agent running in the folder workspace (started > 1h ago so grace window does not mask agent-running)
    fx.setAgents([
      {
        worktreeId: fx.taskWorktreeId,
        paneKey: 'tab-1:leaf-1',
        agentType: 'claude',
        state: 'working',
        prompt: '',
        connectionId: null,
        receivedAt: futureNow,
        stateStartedAt: futureNow - 2 * 60 * 60 * 1000
      }
    ])
    expect(
      (await fx.runner.preview()).rows.find((row) => row.worktreeId === fx.taskWorktreeId)
        ?.evaluation
    ).toEqual({ action: 'keep', cause: 'agent-running', reason: 'merged' })
  })

  it('applies unchanged and inactive rules across all member checkouts as one unit', async () => {
    const fx = await createFolderProjectFixture({
      rules: {
        botWorkspaces: { enabled: false },
        merged: { enabled: false },
        unchanged: { enabled: true, afterDays: 1 },
        inactive: { enabled: false, afterDays: 30, action: 'delete' },
        keepWhen: 'any-local-files'
      }
    })
    const twoDaysLater = advanceClockBy(2 * DAY_MS)

    // Both members unchanged + aged 2 days (> 1 day threshold) -> eligible under unchanged!
    expect(
      (await fx.runner.preview()).rows.find((row) => row.worktreeId === fx.taskWorktreeId)
        ?.evaluation
    ).toEqual({ action: 'delete', reason: 'unchanged' })

    // Recent activity in repo-b resets whole-workspace activity -> kept waiting!
    const twoHoursBeforeFuture = twoDaysLater - 2 * 60 * 60 * 1000
    const repoBGitDir = await git(['rev-parse', '--git-dir'], fx.repoBCheckout)
    await utimes(
      join(repoBGitDir, 'HEAD'),
      twoHoursBeforeFuture / 1000,
      twoHoursBeforeFuture / 1000
    )
    expect(
      (await fx.runner.preview()).rows.find((row) => row.worktreeId === fx.taskWorktreeId)
        ?.evaluation
    ).toEqual({ action: 'keep', cause: 'waiting', waiting: { elapsedDays: 0, afterDays: 1 } })

    // Inactive rule (30 days): repo-a merged, repo-b has pushed unmerged commit.
    vi.restoreAllMocks()
    await squashMergeBranchIntoOriginMain(
      fx.repoA.path,
      fx.repoACheckout,
      'feat/task-1',
      'feature-a.txt'
    )
    await commitFile(fx.repoBCheckout, 'pushed-unmerged.txt', 'pushed\n')
    await git(['push', '-q', 'origin', 'HEAD:refs/heads/feat/task-1'], fx.repoBCheckout)
    fx.setRules({
      ...getDefaultWorkspaceCleanupRules(),
      botWorkspaces: { enabled: false },
      merged: { enabled: false },
      unchanged: { enabled: false, afterDays: 1 },
      inactive: { enabled: true, afterDays: 30, action: 'delete' },
      keepWhen: 'any-local-files'
    })

    // Active 5 days ago -> waiting 5 of 30 days
    advanceClockBy(5 * DAY_MS)
    expect(
      (await fx.runner.preview()).rows.find((row) => row.worktreeId === fx.taskWorktreeId)
        ?.evaluation
    ).toEqual({ action: 'keep', cause: 'waiting', waiting: { elapsedDays: 5, afterDays: 30 } })

    // Inactive 40 days ago (all clean & pushed) -> eligible under inactive!
    vi.restoreAllMocks()
    advanceClockBy(40 * DAY_MS)
    expect(
      (await fx.runner.preview()).rows.find((row) => row.worktreeId === fx.taskWorktreeId)
        ?.evaluation
    ).toEqual({ action: 'delete', reason: 'inactive' })
  })

  it('keeps the whole folder workspace when a workspace terminal survives best-effort PTY teardown', async () => {
    const fx = await createFolderProjectFixture({
      foregroundById: new Map([['stubborn-pty', 'zsh']]),
      hasChildrenById: new Map([['stubborn-pty', false]])
    })
    await squashMergeBranchIntoOriginMain(
      fx.repoA.path,
      fx.repoACheckout,
      'feat/task-1',
      'feature-a.txt'
    )
    advanceClockBy(2 * 60 * 60 * 1000)

    // Idle shell PTY passes beforePtyStop, but stays present in provider inventory after teardown.
    fx.setProcesses([
      {
        id: 'stubborn-pty',
        worktreeId: fx.taskWorktreeId,
        title: 'zsh',
        cwd: fx.repoBCheckout
      }
    ])

    const run = await fx.runner.runNow('cli')
    expect(run.counts).toEqual({ removed: 0, archived: 0, kept: 1, failed: 0 })
    expect(run.rows.find((row) => row.worktreeId === fx.taskWorktreeId)).toMatchObject({
      outcome: 'kept',
      keepCause: 'terminal-running',
      keptOnRecheck: true
    })
    expect((await lstat(fx.taskFolderRoot)).isDirectory()).toBe(true)
    expect((await lstat(fx.repoACheckout)).isDirectory()).toBe(true)
    expect((await lstat(fx.repoBCheckout)).isDirectory()).toBe(true)
    expect(fx.metaById[fx.taskWorktreeId]).toBeDefined()
  })
})
