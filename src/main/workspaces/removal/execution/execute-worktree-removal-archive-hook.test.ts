// Real Git + real shell hook execution for worktree removal archive-hook outcomes (#44907).
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { removeTree } from '#shared/file-write/windows-transient-lock-removal'
import type { Repo } from '#shared/repository/repo-types'
import { WorktreeArchiveHookFailedError } from '#shared/worktree/removal/archive-hook-removal-gate'
import {
  closeWorktreeRemovalRecords,
  failedWorktreeRemovals,
  pendingWorktreeRemovals
} from '../worktree-removal-table'
import {
  finishAcceptedWorktreeRemoval,
  loadWorktreeRemovalRecords
} from '../worktree-background-removal'
import type { WorktreeRemovalContext } from './worktree-removal-request'
import { executeWorktreeRemoval } from './execute-worktree-removal'

const execFileAsync = promisify(execFile)
installRealWorkerThreadChildProcesses()

let scratchDir = ''
let repo!: Repo
const noop = () => {}
const asyncNoop = async () => {}
const SHARED_AUTO: NonNullable<Repo['hookSettings']> = {
  mode: 'auto',
  commandSourcePolicy: 'shared-only',
  scripts: { setup: '', archive: '' }
}
const git = async (args: string[], cwd: string) =>
  (await execFileAsync('git', args, { cwd })).stdout

async function setupFixture(
  orcaYaml: string,
  branches: string[],
  hookSettings?: Repo['hookSettings']
) {
  const repoPath = join(scratchDir, 'repo')
  await git(['init', '-q', '-b', 'main', repoPath], scratchDir)
  await writeFile(join(repoPath, 'seed.txt'), 'seed\n')
  await writeFile(join(repoPath, 'orca.yaml'), orcaYaml)
  await git(['add', '-A'], repoPath)
  const commit =
    '-c user.email=a@b.invalid -c user.name=t -c maintenance.auto=false commit -qm seed'
  await git(commit.split(' '), repoPath)
  repo = {
    id: 'repo',
    path: repoPath,
    displayName: 'repo',
    badgeColor: '',
    addedAt: 0,
    ...(hookSettings ? { hookSettings } : {})
  }
  const wts: string[] = []
  for (const b of branches) {
    const wt = join(scratchDir, `wt-${b}`)
    await git(['worktree', 'add', '-q', wt, '-b', `feature/${b}`], repoPath)
    wts.push(wt)
  }
  return wts
}

function makeCtx(
  opts: { onGateFinish?: () => Promise<void>; hasMeta?: boolean } = {}
): WorktreeRemovalContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: supplies only members read by executeWorktreeRemoval.
  return {
    mainWindow: { isDestroyed: () => true },
    store: {
      getWorktreeMeta: () => (opts.hasMeta ? { displayName: 'orphan', createdAt: 1 } : undefined),
      removeWorktreeMeta: noop,
      getAllWorktreeMeta: () => ({}),
      getRepos: () => [repo],
      getRepo: () => repo,
      getProjectHostSetups: () => [],
      getProfileStorageDirectory: () => scratchDir
    },
    runtime: {
      parts: {
        browser: { releaseRemovedWorktreeHostSessions: noop },
        commands: {
          acquireFileWatcherRemoval: async () => ({ finish: opts.onGateFinish ?? asyncNoop }),
          closeFileWatchersForRemoval: asyncNoop
        },
        ptyHost: { getPtyLivenessVerdict: () => null },
        stops: { stopTerminalsForWorktree: async () => ({ stopped: 0 }) },
        workspaces: { clearOptimisticReconcileToken: noop },
        workspaceRemoval: { publishWorktreeRemovalChange: noop }
      }
    }
  } as unknown as WorktreeRemovalContext
}

type RmOpts = { force?: boolean; skipArchive?: boolean; allowFailedArchiveHook?: boolean }
const removeWt = (wt: string, opts: RmOpts = {}, ctx = makeCtx()) =>
  executeWorktreeRemoval(
    ctx,
    { worktreeId: `repo::${wt}`, force: false, skipArchive: false, ...opts },
    repo,
    'repo',
    wt,
    'local'
  )
const finishWt = async (wt: string, opts?: RmOpts) =>
  finishAcceptedWorktreeRemoval(await removeWt(wt, opts), `repo::${wt}`, 'local')

beforeEach(async () => {
  scratchDir = await realpath(await mkdtemp(join(tmpdir(), 'orca-archive-hook-removal-')))
  await mkdir(join(scratchDir, 'records'), { recursive: true })
  await loadWorktreeRemovalRecords(join(scratchDir, 'records'))
})

afterEach(async () => {
  pendingWorktreeRemovals.clear()
  failedWorktreeRemovals.clear()
  await closeWorktreeRemovalRecords()
  await removeTree(scratchDir)
})

describe.skipIf(process.platform === 'win32')(
  'executeWorktreeRemoval archive hook reporting',
  () => {
    it('refuses on failed archive hook and reports archiveHookOverride when waived', async () => {
      const failYaml = 'scripts:\n  archive: |\n    echo "boom" >&2\n    exit 7\n'
      const [wt] = await setupFixture(failYaml, ['fail'], SHARED_AUTO)
      await expect(removeWt(wt, { allowFailedArchiveHook: false })).rejects.toThrow(
        WorktreeArchiveHookFailedError
      )
      expect(existsSync(wt)).toBe(true)

      const res = await finishWt(wt, { allowFailedArchiveHook: true })
      const expected = { worktreePath: wt, outcome: 'exited', exitCode: 7, overridden: true }
      expect(res.archiveHookOverride).toMatchObject(expected)
      expect(existsSync(wt)).toBe(false)
    })
  }
)
