// Real Git, a real archive hook and a real process: a Git companion is deleted with its workspace, so it is checked first.
import { execFile, execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { TaskFolderMemberCheckout } from '../../../../shared/project/task-folder/task-folder-types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import { WorkspaceProcessesRefusedError } from '../../../../shared/worktree/removal/workspace-processes-refusal'
import {
  closeWorktreeRemovalRecords,
  failedWorktreeRemovals,
  pendingWorktreeRemovals
} from '../../../workspaces/removal/worktree-removal-table'
import { loadWorktreeRemovalRecords } from '../../../workspaces/removal/worktree-background-removal'
import { listWorktreesStrict } from '../../../git/worktrees/catalog/worktree-listing'
import { removeRuntimeRegisteredLocalWorktree } from '../../../runtime/workspaces/removal/runtime-registered-local-worktree-removal'
import type { WorktreeIpcContext } from '../worktree-ipc-context'
import { executeWorktreeRemoval } from './execute-worktree-removal'
import { removeFolderWorkspace } from './remove-folder-workspace'
import { removeOrphanOrFolderWorktree } from '../../../runtime/workspaces/removal/workspace-registration-removal'

const execFileAsync = promisify(execFile)
installRealWorkerThreadChildProcesses()

let scratchDir = ''
let repo!: Repo
// Only the task-folder fields are read before the refusal.
let meta: Partial<WorktreeMeta> | undefined
const pids: number[] = []
const noop = () => {}
const asyncNoop = async () => {}
const git = async (args: string[], cwd: string) =>
  (await execFileAsync('git', args, { cwd })).stdout

const paths = () => ({
  repoPath: join(scratchDir, 'repo'),
  anchor: join(scratchDir, 'task', 'web'),
  companion: join(scratchDir, 'task', 'api'),
  hookPid: join(scratchDir, 'hook-pid')
})

async function setupFixture(archive: string): Promise<{ anchor: string; companion: string }> {
  const { repoPath, anchor, companion } = paths()
  await git(['init', '-q', '-b', 'main', repoPath], scratchDir)
  await writeFile(join(repoPath, 'orca.yaml'), `scripts:\n  archive: |\n    ${archive}\n`)
  await git(['add', '-A'], repoPath)
  await git(
    ['-c', 'user.email=a@b.invalid', '-c', 'user.name=t', 'commit', '-qm', 'seed'],
    repoPath
  )
  repo = {
    id: 'repo',
    path: repoPath,
    displayName: 'repo',
    badgeColor: '',
    addedAt: 0,
    hookSettings: { mode: 'auto', scripts: { setup: '', archive } }
  }
  await git(['worktree', 'add', '-q', anchor, '-b', 'web'], repoPath)
  await git(['worktree', 'add', '-q', companion, '-b', 'api'], repoPath)
  const member: TaskFolderMemberCheckout = {
    memberId: 'api',
    displayName: 'api',
    kind: 'git',
    sourcePath: repoPath,
    checkoutPath: companion,
    relativePath: 'api'
  }
  meta = {
    displayName: 'task',
    taskFolderRoot: join(scratchDir, 'task'),
    taskFolderMembers: [member]
  }
  return { anchor, companion }
}

// The shell exits at once, so the sleep is re-parented away from this test like a dev server an agent left behind.
function startOrphan(cwd: string): number {
  const pid = execFileSync('sh', ['-c', 'sleep 60 >/dev/null 2>&1 & echo $!'], {
    cwd,
    encoding: 'utf-8'
  })
  return Number(pid.trim())
}

function makeCtx(): WorktreeIpcContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: supplies only members read before the refusal.
  return {
    mainWindow: { isDestroyed: () => true },
    store: {
      getWorktreeMeta: () => meta,
      getWorktreeMetaForHost: () => meta,
      removeWorktreeMeta: noop,
      getAllWorktreeMeta: () => ({}),
      getRepos: () => [repo],
      getProfileStorageDirectory: () => scratchDir
    },
    runtime: {
      acquireFileWatcherRemoval: async () => ({ finish: asyncNoop }),
      closeFileWatchersForRemoval: asyncNoop,
      stopTerminalsForWorktree: async () => ({ stopped: 0 }),
      clearOptimisticReconcileToken: noop,
      publishWorktreeRemovalChange: noop,
      releaseRemovedWorktreeHostSessions: noop
    }
  } as unknown as WorktreeIpcContext
}

// The hook leaves a process in the companion after the check before it found none.
const hookStartingProcess = () => {
  const { companion, hookPid } = paths()
  // `cd` runs before the process starts, so it is in the companion as soon as it exists.
  return `cd "${companion}" && { sleep 60 >/dev/null 2>&1 & echo $! > "${hookPid}"; }`
}

const hookRemovingCheckout = () => {
  const { repoPath, anchor } = paths()
  return `${hookStartingProcess()}; git -C "${repoPath}" worktree remove --force "${anchor}"`
}

async function hookProcess(): Promise<number> {
  return Number((await readFile(paths().hookPid, 'utf8')).trim())
}

function runtimeRemoval(
  anchor: string,
  registeredWorktree: GitWorktreeInfo
): Parameters<typeof removeRuntimeRegisteredLocalWorktree>[0] {
  return {
    repo,
    target: { id: `repo::${anchor}`, repoId: repo.id, path: anchor },
    registeredWorktree,
    removedPushTarget: undefined,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal store slice read by runtime removal.
    store: makeCtx().store as never,
    localOptions: {},
    hasLocalOptions: false,
    force: false,
    runHooks: true,
    allowFailedArchiveHook: false,
    allowUnverifiedPtyStop: true,
    workspaceProcesses: { checkWorkspaceProcesses: true },
    deleteBranch: true,
    isArchive: false,
    acquireWatcherRemoval: async () => ({ finish: asyncNoop }),
    stopPtys: asyncNoop,
    closeWatchers: asyncNoop,
    preserveBranchHead: (result) => result ?? {},
    finishRemoval: asyncNoop,
    onRemoved: noop,
    publish: noop
  }
}

async function refusedPids(removal: Promise<unknown>): Promise<number[]> {
  const error = await removal.then(
    () => null,
    (caught: unknown) => caught
  )
  expect(error).toBeInstanceOf(WorkspaceProcessesRefusedError)
  return error instanceof WorkspaceProcessesRefusedError
    ? error.data.processes.map(({ pid }) => pid)
    : []
}

beforeEach(async () => {
  scratchDir = await realpath(await mkdtemp(join(tmpdir(), 'orca-companion-processes-')))
  await mkdir(join(scratchDir, 'records'), { recursive: true })
  await loadWorktreeRemovalRecords(join(scratchDir, 'records'))
})

afterEach(async () => {
  // A hook's process is stopped here too, even when the test failed before reading its PID.
  const hookPid = await readFile(paths().hookPid, 'utf8').catch(() => '')
  for (const pid of [...pids.splice(0), ...(hookPid ? [Number(hookPid.trim())] : [])]) {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      // Already gone.
    }
  }
  pendingWorktreeRemovals.clear()
  failedWorktreeRemovals.clear()
  await closeWorktreeRemovalRecords()
  await removeTree(scratchDir)
})

describe.skipIf(process.platform === 'win32')(
  'removal with a process outside Orca in a Git companion checkout',
  () => {
    it('refuses before the archive hook runs, from the app and from the CLI runtime', async () => {
      const marker = join(scratchDir, 'archive-ran.txt')
      const { anchor, companion } = await setupFixture(`printf ran > "${marker}"`)
      const pid = startOrphan(companion)
      pids.push(pid)

      const fromApp = executeWorktreeRemoval(
        makeCtx(),
        { worktreeId: `repo::${anchor}`, force: false, checkWorkspaceProcesses: true },
        repo,
        'repo',
        anchor,
        'local'
      )
      expect(await refusedPids(fromApp)).toEqual([pid])

      const list = await listWorktreesStrict(repo.path)
      const fromCli = removeRuntimeRegisteredLocalWorktree(
        runtimeRemoval(
          anchor,
          list.find((entry) => entry.path === anchor)!
        )
      )
      expect(await refusedPids(fromCli)).toEqual([pid])

      expect([existsSync(marker), existsSync(anchor), existsSync(companion)]).toEqual([
        false,
        true,
        true
      ])
    })

    it('refuses over a process the archive hook left in a Git companion after removing the checkout itself', async () => {
      const { anchor, companion } = await setupFixture(hookRemovingCheckout())

      const fromApp = executeWorktreeRemoval(
        makeCtx(),
        { worktreeId: `repo::${anchor}`, force: false, checkWorkspaceProcesses: true },
        repo,
        'repo',
        anchor,
        'local'
      )

      expect(await refusedPids(fromApp)).toEqual([await hookProcess()])
      expect([existsSync(anchor), existsSync(companion)]).toEqual([false, true])
    })

    it('refuses over a process the archive hook left in a Git companion, from the CLI runtime', async () => {
      const { anchor, companion } = await setupFixture(hookRemovingCheckout())
      const list = await listWorktreesStrict(repo.path)

      const fromCli = removeRuntimeRegisteredLocalWorktree(
        runtimeRemoval(
          anchor,
          list.find((entry) => entry.path === anchor)!
        )
      )

      expect(await refusedPids(fromCli)).toEqual([await hookProcess()])
      expect([existsSync(anchor), existsSync(companion)]).toEqual([false, true])
    })

    it('refuses a folder workspace whose Git companion is in use, before its archive hook runs', async () => {
      const marker = join(scratchDir, 'archive-ran.txt')
      const { companion } = await setupFixture(`printf ran > "${marker}"`)
      const pid = startOrphan(companion)
      pids.push(pid)

      const removal = removeFolderWorkspace(
        makeCtx(),
        { worktreeId: 'repo::folder-workspace', force: false, checkWorkspaceProcesses: true },
        repo,
        'repo',
        'local'
      )

      expect(await refusedPids(removal)).toEqual([pid])
      expect([existsSync(marker), existsSync(companion)]).toEqual([false, true])
    })
    it('refuses a folder workspace over a process its archive hook left in a Git companion', async () => {
      const { companion } = await setupFixture(hookStartingProcess())

      const fromApp = removeFolderWorkspace(
        makeCtx(),
        { worktreeId: 'repo::folder-workspace', force: false, checkWorkspaceProcesses: true },
        repo,
        'repo',
        'local'
      )

      expect(await refusedPids(fromApp)).toEqual([await hookProcess()])
      expect(existsSync(companion)).toBe(true)
    })

    it('refuses a folder workspace over a process its archive hook left in a Git companion, from the CLI runtime', async () => {
      const { companion } = await setupFixture(hookStartingProcess())

      const fromCli = removeOrphanOrFolderWorktree({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the refusal comes before any runtime member is read.
        runtime: {} as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal store slice read before the refusal.
        store: makeCtx().store as never,
        removalTarget: { id: 'repo::folder-workspace', repoId: repo.id, path: repo.path },
        removalHostId: 'local',
        repo: { ...repo, kind: 'folder' },
        requested: { runHooks: true, allowFailedArchiveHook: false, checkWorkspaceProcesses: true }
      })

      expect(await refusedPids(fromCli)).toEqual([await hookProcess()])
      expect(existsSync(companion)).toBe(true)
    })
  }
)
