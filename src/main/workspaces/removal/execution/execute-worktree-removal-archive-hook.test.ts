// Real Git + real shell hook execution for worktree removal archive-hook outcomes (#44907).
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  realpath,
  rename,
  symlink,
  unlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
import { createWorktreeSharedPaths } from '../../linked-paths/worktree-symlinks'
import * as transparentFs from '../../../filesystem/asar-transparent-fs'
import { runSerializedWorktreeRemovalAcceptance } from '../worktree-removal-acceptance-queue'

vi.mock('../../../filesystem/asar-transparent-fs', { spy: true })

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
  opts: { onGateFinish?: () => Promise<void>; hasMeta?: boolean; others?: Repo[] } = {}
): WorktreeRemovalContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: supplies only members read by executeWorktreeRemoval.
  return {
    mainWindow: { isDestroyed: () => true },
    store: {
      getWorktreeMeta: () => (opts.hasMeta ? { displayName: 'orphan', createdAt: 1 } : undefined),
      removeWorktreeMeta: noop,
      getAllWorktreeMeta: () => ({}),
      getAllWorktreeMetaForHost: () => ({}),
      getFolderWorkspaces: () => [],
      getRepos: () => [repo, ...(opts.others ?? [])],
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

type RmOpts = {
  force?: boolean
  skipArchive?: boolean
  allowFailedArchiveHook?: boolean
  approvedArchiveHash?: string
}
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
    it('puts shared links back when Git refuses the delete after they were unlinked', async () => {
      const [wt] = await setupFixture('worktree:\n  sharedDirectories:\n    - node_modules\n', [
        'links'
      ])
      const shared = join(repo.path, 'node_modules')
      await mkdir(shared)
      await createWorktreeSharedPaths(repo.path, wt, ['node_modules'])
      const ctx = makeCtx()
      ctx.runtime.parts.stops.stopTerminalsForWorktree = async () => {
        await writeFile(join(wt, 'late.txt'), 'written while the terminal stopped')
        return { stopped: 1 }
      }
      const removal = removeWt(wt, {}, ctx).then((accepted) =>
        finishAcceptedWorktreeRemoval(accepted, `repo::${wt}`, 'local')
      )
      await expect(removal).rejects.toThrow()
      expect(existsSync(join(wt, 'late.txt'))).toBe(true)
      expect(await readlink(join(wt, 'node_modules'))).toBe(shared)

      await unlink(join(wt, 'late.txt'))
      await finishWt(wt)
      expect(existsSync(wt)).toBe(false)
      expect(existsSync(shared)).toBe(true)
    })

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

    it.skipIf(process.getuid?.() === 0).each([
      ['readable', 0o755, false],
      ['unreadable', 0, false],
      ['spelled past the link its workspace was moved behind', 0o755, true]
    ])('keeps another project inside the worktree, even forced: %s', async (_, mode, moved) => {
      const [wt] = await setupFixture('', ['base/outer'])
      const base = join(scratchDir, 'wt-base')
      const target = moved ? join(scratchDir, 'moved') : base
      if (moved) {
        await rename(base, target)
        await symlink(target, base)
      }
      const parent = join(target, 'outer', 'parent')
      const inner = join(parent, 'inner')
      await git(['clone', '-q', repo.path, inner], scratchDir)
      await chmod(parent, mode)
      const ctx = makeCtx({ others: [{ ...repo, id: 'inner', path: inner }] })
      const outcome = await removeWt(wt, { force: true }, ctx)
        .then((accepted) => finishAcceptedWorktreeRemoval(accepted, `repo::${wt}`, 'local'))
        .catch((error: unknown) => error)
      await chmod(parent, 0o755).catch(noop)
      expect(existsSync(join(inner, 'seed.txt'))).toBe(true)
      expect(outcome).toMatchObject({
        message: `Refusing to delete worktree because it contains another registered worktree: ${inner}`
      })
    })

    it.runIf(process.platform === 'linux')(
      'deletes the next workspace while the first holds a drive that never answers',
      async () => {
        const [one, two] = await setupFixture('scripts: {}\n', ['one', 'two'])
        const share = join(one, 'share')
        await mkdir(share)
        const { readdirWithFileTypes, readUtf8File } = await vi.importActual<typeof transparentFs>(
          '../../../filesystem/asar-transparent-fs'
        )
        vi.mocked(transparentFs.readUtf8File).mockImplementation((path) =>
          path === '/proc/self/mountinfo'
            ? Promise.resolve(`36 21 0:50 / ${share} rw - fuse.sshfs host rw`)
            : readUtf8File(path)
        )
        vi.mocked(transparentFs.readdirWithFileTypes).mockImplementation((path) =>
          path === share ? new Promise(() => {}) : readdirWithFileTypes(path)
        )
        const queued = (wt: string) =>
          runSerializedWorktreeRemovalAcceptance(repo.path, () => finishWt(wt, { force: true }))

        const first = queued(one).catch((error: Error) => error.message)
        await queued(two)
        expect(existsSync(two)).toBe(false)
        expect(await first).toContain(`${share} is a mounted drive, so Orca deleted nothing.`)
        expect(existsSync(share)).toBe(true)
      }
    )

    it('runs only the approved archive script when it changes between two queued deletes', async () => {
      const log = join(scratchDir, 'ran.log')
      const next = join(scratchDir, 'next.yaml')
      const archive = (script: string) => `scripts:\n  archive: ${script}\n`
      const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')
      // The first delete's script replaces itself, so the file changes while the second one waits.
      const first = `echo first >> '${log}' && cp '${next}' '${join(scratchDir, 'repo', 'orca.yaml')}'`
      const second = `echo second >> '${log}'`
      const [one, two, unpinned] = await setupFixture(
        archive(first),
        ['one', 'two', 'unpinned'],
        SHARED_AUTO
      )
      await writeFile(next, archive(second))
      const queued = (wt: string, approvedArchiveHash?: string) =>
        runSerializedWorktreeRemovalAcceptance(repo.path, () =>
          finishWt(wt, { approvedArchiveHash })
        )

      const [ran, refused] = await Promise.allSettled([
        queued(one, sha256(first)),
        queued(two, sha256(first))
      ])
      expect(ran).toMatchObject({ status: 'fulfilled', value: { archiveHookRan: true } })
      expect(refused).toMatchObject({
        status: 'rejected',
        reason: { message: expect.stringContaining('orca.yaml changed after you approved it') }
      })
      expect(await readFile(log, 'utf8')).toBe('first\n')
      expect([existsSync(one), existsSync(two)]).toEqual([false, true])

      await queued(two, sha256(second))
      expect(await readFile(log, 'utf8')).toBe('first\nsecond\n')
      expect(existsSync(two)).toBe(false)
      // Clients that send no hash keep running whatever the file holds.
      await queued(unpinned)
      expect(await readFile(log, 'utf8')).toBe('first\nsecond\nsecond\n')
    })
  }
)
