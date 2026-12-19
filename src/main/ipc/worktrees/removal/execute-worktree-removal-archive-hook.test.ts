// Real Git + real shell hook execution for worktree removal archive-hook outcomes (#44907).
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import type { Repo } from '../../../../shared/repository/repo-types'
import { WorktreeArchiveHookFailedError } from '../../../../shared/worktree/removal/archive-hook-removal-gate'
import {
  closeWorktreeRemovalRecords,
  failedWorktreeRemovals,
  pendingWorktreeRemovals
} from '../../../workspaces/removal/worktree-removal-table'
import {
  finishAcceptedWorktreeRemoval,
  loadWorktreeRemovalRecords,
  waitForPendingWorktreeRemoval
} from '../../../workspaces/removal/worktree-background-removal'
import { listWorktreesStrict } from '../../../git/worktrees/catalog/worktree-listing'
import { removeRuntimeRegisteredLocalWorktree } from '../../../runtime/workspaces/removal/runtime-registered-local-worktree-removal'
import type { WorktreeIpcContext } from '../worktree-ipc-context'
import { executeWorktreeRemoval } from './execute-worktree-removal'
import { Store } from '../../../persistence/loading-store/store'
import {
  closeTestStores,
  createSqliteTestStore
} from '../../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '../../../runtime/rpc/server/runtime-rpc'
import { WORKTREE_METHODS } from '../../../runtime/rpc/methods/workspaces/worktree'
import { LocalPtyProvider } from '../../../providers/local-pty/local-pty-provider'
import { removeRecipeWorkspace } from '../../../ephemeral-vm/workspace-removal'
import { upsertEphemeralVmRuntime } from '../../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store'
import { parsePairingCode } from '../../../../shared/remote-runtime/pairing/pairing'
import { pairedRuntimeConnectionFromOffer } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { sendRemoteRuntimeRequestOnSocket } from '../../../../shared/remote-runtime/requests/remote-runtime-request-socket'
import { RECIPE_REMOVAL_REQUEST_TIMEOUT_MS } from '../../../../shared/remote-runtime/ephemeral-vm-recipes/recipe-host-removal'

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
): WorktreeIpcContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: supplies only members read by executeWorktreeRemoval.
  return {
    mainWindow: { isDestroyed: () => true },
    store: {
      getWorktreeMeta: () => (opts.hasMeta ? { displayName: 'orphan', createdAt: 1 } : undefined),
      removeWorktreeMeta: noop,
      getAllWorktreeMeta: () => ({}),
      getRepos: () => [repo],
      getProfileStorageDirectory: () => scratchDir
    },
    runtime: {
      acquireFileWatcherRemoval: async () => ({ finish: opts.onGateFinish ?? asyncNoop }),
      closeFileWatchersForRemoval: asyncNoop,
      stopTerminalsForWorktree: async () => ({ stopped: 0 }),
      clearOptimisticReconcileToken: noop,
      publishWorktreeRemovalChange: noop,
      releaseRemovedWorktreeHostSessions: noop
    }
  } as unknown as WorktreeIpcContext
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

const longArchiveTest = it.skipIf(
  process.env.ORCA_TEST_LONG_ARCHIVE !== '1' || process.platform === 'win32'
)

longArchiveTest(
  'removes a local worktree after a 125-second archive',
  { timeout: 175_000 },
  async () => {
    const marker = join(scratchDir, 'archive-finished')
    const [worktree] = await setupFixture(
      `archiveTimeoutSeconds: 150\nscripts:\n  archive: sleep 125 && touch "${marker}"\n`,
      ['local-long'],
      SHARED_AUTO
    )
    expect(await finishWt(worktree)).toMatchObject({ archiveHookRan: true })
    expect(existsSync(marker)).toBe(true)
    expect(existsSync(worktree)).toBe(false)
  }
)

longArchiveTest(
  'runs recipe teardown after a 125-second archive',
  { timeout: 175_000 },
  async () => {
    const marker = join(scratchDir, 'archive-finished')
    const destroyed = join(scratchDir, 'destroy-finished')
    const [worktree] = await setupFixture(
      `archiveTimeoutSeconds: 150\nscripts:\n  archive: sleep 125 && touch "${marker}"\n`,
      ['recipe'],
      SHARED_AUTO
    )
    const worktreeId = `repo::${worktree}`
    const store = createSqliteTestStore(Store, { dataFile: join(scratchDir, 'state.json') })
    store.addRepo(repo)
    const provider = new LocalPtyProvider()
    const server = new OrcaRuntimeRpcServer({
      runtime: new OrcaRuntimeService(store, undefined, { getLocalProvider: () => provider }),
      userDataPath: scratchDir,
      enableWebSocket: true,
      wsPort: 0,
      methods: WORKTREE_METHODS
    })
    try {
      const record = {
        id: 'recipe-instance',
        recipeId: 'fixture',
        status: 'running' as const,
        cleanupStatus: 'not_started' as const,
        runtimeEnvironmentId: 'recipe-env',
        workspaceId: worktreeId,
        createdAt: 1000,
        updatedAt: 1000,
        recipeResult: {
          schemaVersion: 1 as const,
          connection: {
            type: 'ssh' as const,
            projectRoot: repo.path,
            target: { label: 'Fixture', host: 'fixture.invalid', port: 22, username: 'fixture' }
          },
          userData: {}
        }
      }
      upsertEphemeralVmRuntime(scratchDir, record)
      await server.start()
      const offer = server.createPairingOffer({
        address: '127.0.0.1',
        scope: 'runtime',
        name: 'Recipe fixture'
      })
      if (!offer.available) {
        throw new Error('pairing unavailable')
      }
      const connection = pairedRuntimeConnectionFromOffer(parsePairingCode(offer.pairingUrl)!)
      const result = await removeRecipeWorkspace(
        scratchDir,
        {
          worktree: `id:${worktreeId}`,
          hostId: 'runtime:recipe-env',
          destroyHost: true,
          force: true,
          runHooks: true
        },
        {
          call: (_environmentId, method, params) =>
            sendRemoteRuntimeRequestOnSocket(
              connection,
              method,
              params,
              RECIPE_REMOVAL_REQUEST_TIMEOUT_MS
            ),
          cleanup: async () => {
            expect(existsSync(marker)).toBe(true)
            expect(existsSync(worktree)).toBe(false)
            await execFileAsync('/usr/bin/touch', [destroyed])
            return { ...record, status: 'cleaned' }
          }
        }
      )
      expect(result).toMatchObject({
        removed: true,
        archiveHookRan: true,
        host: { state: 'destroyed' }
      })
      expect(existsSync(destroyed)).toBe(true)
    } finally {
      await server.stop()
      await closeTestStores()
    }
  }
)

afterEach(async () => {
  pendingWorktreeRemovals.clear()
  failedWorktreeRemovals.clear()
  await closeWorktreeRemovalRecords()
  await removeTree(scratchDir)
})

describe.skipIf(process.platform === 'win32')(
  'executeWorktreeRemoval archive hook reporting',
  () => {
    it('reports archiveHookRan on auto run and archiveHookSkipped when skipArchive is true', async () => {
      const marker = join(scratchDir, 'archive-ran.txt')
      const cmd = `printf '%s' "$PWD" > "${marker}"`
      const settings = { mode: 'auto' as const, scripts: { setup: '', archive: cmd } }
      const [runWt, skipWt] = await setupFixture(
        `scripts:\n  archive: |\n    ${cmd}\n`,
        ['run', 'skip'],
        settings
      )
      const runRes = await finishWt(runWt)
      expect(await readFile(marker, 'utf8')).toBe(runWt)
      expect([runRes.archiveHookRan, runRes.archiveHookSkipped, existsSync(runWt)]).toEqual([
        true,
        undefined,
        false
      ])

      await removeTree(marker)
      const skipRes = await finishWt(skipWt, { skipArchive: true })
      expect([existsSync(marker), existsSync(skipWt), skipRes.archiveHookSkipped]).toEqual([
        false,
        false,
        { reason: 'skipped' }
      ])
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
    it('keeps the workspace when the shared archive script fails and the local one succeeds', async () => {
      const [wt] = await setupFixture('scripts:\n  archive: (exit 7)\n', ['both'], {
        mode: 'auto',
        commandSourcePolicy: 'run-both',
        scripts: { setup: '', archive: 'echo local cleanup' }
      })
      await expect(removeWt(wt)).rejects.toMatchObject({ data: { exitCode: 7 } })
      expect(existsSync(wt)).toBe(true)
    })
    it('distinguishes checkout-missing vs not-attempted and delivers skip status to joiners', async () => {
      const branches = ['unreg', 'orphan', 'join-ipc', 'join-runtime']
      const [missingWt, orphanWt, ipcWt, rtWt] = await setupFixture(
        'scripts:\n  archive: echo no\n',
        branches,
        SHARED_AUTO
      )
      await removeTree(missingWt)
      await git(['worktree', 'prune'], repo.path)
      expect((await removeWt(missingWt, { force: true })).archiveHookSkipped).toEqual({
        reason: 'checkout-missing'
      })
      const gitFile = await readFile(join(orphanWt, '.git'), 'utf-8')
      await removeTree(gitFile.trim().replace(/^gitdir:\s*/, ''))
      const orphanRes = await removeWt(orphanWt, { force: true }, makeCtx({ hasMeta: true }))
      expect([orphanRes.archiveHookSkipped, existsSync(orphanWt)]).toEqual([
        { reason: 'not-attempted' },
        false
      ])
      const ipcGate = Promise.withResolvers<void>()
      const ipcCtx = makeCtx({ onGateFinish: () => ipcGate.promise })
      expect((await removeWt(ipcWt, { skipArchive: true }, ipcCtx)).removing).toBe(true)
      const joinedIpc = waitForPendingWorktreeRemoval(`repo::${ipcWt}`, 'local')
      ipcGate.resolve()
      expect((await joinedIpc)?.archiveHookSkipped).toEqual({ reason: 'skipped' })
      const rtGate = Promise.withResolvers<void>()
      const list = await listWorktreesStrict(repo.path)
      const rtAccepted = await removeRuntimeRegisteredLocalWorktree({
        repo,
        target: { id: `repo::${rtWt}`, repoId: repo.id, path: rtWt },
        registeredWorktree: list.find((e) => e.path === rtWt)!,
        removedPushTarget: undefined,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal store slice read by runtime removal.
        store: makeCtx().store as never,
        localOptions: {},
        hasLocalOptions: false,
        force: false,
        runHooks: false,
        allowFailedArchiveHook: false,
        allowUnverifiedPtyStop: true,
        deleteBranch: true,
        isArchive: false,
        acquireWatcherRemoval: async () => ({ finish: asyncNoop }),
        stopPtys: asyncNoop,
        closeWatchers: asyncNoop,
        preserveBranchHead: (result) => result ?? {},
        finishRemoval: () => rtGate.promise,
        onRemoved: noop,
        publish: noop
      })
      expect(rtAccepted.removing).toBe(true)
      const joinedRt = waitForPendingWorktreeRemoval(`repo::${rtWt}`, 'local')
      rtGate.resolve()
      expect(await joinedRt).toMatchObject({
        archiveHookSkipped: { reason: 'skipped' },
        warning: expect.stringContaining('archive hook skipped')
      })
    })
  }
)
