// Real Git: deleting dead/prunable worktrees whose directory still exists on disk without `.git`.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rmdir,
  symlink,
  unlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultPersistedState } from '#shared/orca-profiles/constants'
import {
  markAntigravityWorkspaceTrusted,
  markCodexProjectTrusted
} from '../../../agent-launch/trust/agent-trust-presets'
import { listDetectedWorktreesForCapturedRepo } from '../../../ipc/worktrees/listing/detected-provider-listing'
import { Store } from '../../../persistence/loading-store/store'
import type * as PathPresence from '../../catalog/local-worktree-path-presence'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { hostWorktreeTarget } from '#shared/worktree/host-qualified-identity'
import { removeTree } from '#shared/file-write/windows-transient-lock-removal'
import {
  closeWorktreeRemovalRecords,
  failedWorktreeRemovals,
  pendingWorktreeRemovals
} from '../worktree-removal-table'
import {
  finishAcceptedWorktreeRemoval,
  loadWorktreeRemovalRecords
} from '../worktree-background-removal'
import { listWorktreesStrict } from '../../../git/worktrees/catalog/worktree-listing'
import { areWorktreePathsEqual } from '../../../git/worktrees/catalog/worktree-path-comparison'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import { recoverPartialLocalWorktreeRemoval } from '../local-worktree-removal-recovery'
import { withUnregisteredRemovalCheckouts } from '../worktree-removal-listing'
import { resolveArchivableCheckout } from '../../../runtime/workspaces/archive/workspace-archive-checkout'
import type { WorktreeRemovalContext } from './worktree-removal-request'
import { executeWorktreeRemoval } from './execute-worktree-removal'

const execFileAsync = promisify(execFile)
const duringParentCheck = vi.hoisted((): { run?: () => Promise<void> } => ({}))
vi.mock('../../catalog/local-worktree-path-presence', async (importOriginal) => {
  const actual = await importOriginal<typeof PathPresence>()
  return {
    ...actual,
    localWorktreePathPresence: async (path: string) => {
      const { run } = duringParentCheck
      if (run && path === scratchDir) {
        duringParentCheck.run = undefined
        await run()
      }
      return actual.localWorktreePathPresence(path)
    }
  }
})
installRealWorkerThreadChildProcesses()

let scratchDir = ''

async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd })
  return stdout
}

async function initRepo(path: string): Promise<void> {
  await mkdir(path, { recursive: true })
  await git(['init', '-q'], path)
  await git(['config', 'user.email', 'removal@example.invalid'], path)
  await git(['config', 'user.name', 'Worktree Removal'], path)
  await git(['config', 'maintenance.auto', 'false'], path)
  await writeFile(join(path, 'seed.txt'), 'seed\n')
  await git(['add', '-A'], path)
  await git(['commit', '-qm', 'seed'], path)
  await writeFile(join(path, 'orca.yaml'), 'scripts:\n  archive: exit 1\n')
}

function createTestContext(
  repo: { id: string; path: string; displayName: string; badgeColor: string; addedAt: number },
  onMetadataRemoved: () => void
): WorktreeRemovalContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test context provides the members read by executeWorktreeRemoval.
  return {
    mainWindow: { isDestroyed: () => true },
    store: {
      getWorktreeMeta: () => undefined,
      removeWorktreeMeta: () => {
        onMetadataRemoved()
      },
      getAllWorktreeMeta: () => ({}),
      getFolderWorkspaces: () => [],
      getRepos: () => [repo],
      getRepo: () => repo,
      getSettings: () => ({}),
      getProfileStorageDirectory: () => scratchDir
    },
    runtime: {
      parts: {
        browser: { releaseRemovedWorktreeHostSessions: () => {} },
        commands: {
          acquireFileWatcherRemoval: async () => ({ finish: async () => {} }),
          closeFileWatchersForRemoval: async () => {}
        },
        ptyHost: { getPtyLivenessVerdict: () => null },
        stops: { stopTerminalsForWorktree: async () => ({ stopped: 0 }) },
        workspaces: { clearOptimisticReconcileToken: () => {} },
        workspaceRemoval: { publishWorktreeRemovalChange: () => {} }
      }
    },
    worktreeRemovalsInFlight: new Map(),
    options: {}
  } as unknown as WorktreeRemovalContext
}

/** A two-repository workspace whose linked repository has an edit that refuses an unforced delete. */
async function createRefusedWorkspace() {
  const agentHome = join(scratchDir, 'agent-home')
  vi.stubEnv('HOME', agentHome)
  vi.stubEnv('ORCA_USER_DATA_PATH', join(scratchDir, 'user-data'))
  const repoPath = join(scratchDir, 'repo')
  const linkedSource = join(scratchDir, 'linked-repo')
  const taskRoot = join(scratchDir, 'task')
  const mainPath = join(taskRoot, 'main')
  const linkedPath = join(taskRoot, 'linked')
  await initRepo(repoPath)
  await initRepo(linkedSource)
  await unlink(join(repoPath, 'orca.yaml'))
  await mkdir(taskRoot)
  await git(['worktree', 'add', '-q', mainPath, '-b', 'feature/task'], repoPath)
  await git(['worktree', 'add', '-q', linkedPath, '-b', 'feature/task'], linkedSource)
  await writeFile(join(linkedPath, 'seed.txt'), 'edited\n')

  const codexConfig = join(agentHome, '.codex', 'config.toml')
  await mkdir(join(agentHome, '.codex'), { recursive: true })
  await writeFile(codexConfig, '[projects."/someone/else"]\ntrust_level = "trusted"\n')
  markAntigravityWorkspaceTrusted(mainPath, agentHome)
  await markCodexProjectTrusted(mainPath, [codexConfig])
  const readTrust = async () => ({
    antigravity: JSON.parse(
      await readFile(join(agentHome, '.gemini', 'antigravity-cli', 'settings.json'), 'utf8')
    ).trustedWorkspaces,
    codex: [...(await readFile(codexConfig, 'utf8')).matchAll(/^\[projects\."(.*)"\]$/gm)].map(
      ([, path]) => path
    )
  })

  const repo = { id: 'repo', path: repoPath, displayName: 'repo', badgeColor: '', addedAt: 0 }
  const worktreeId = `repo::${mainPath}`
  const state = getDefaultPersistedState(scratchDir)
  state.repos = [repo]
  const store = new Store({
    dataFile: join(scratchDir, 'orca-state.json'),
    profileStateAuthority: {
      readSerializedState: () => JSON.stringify(state),
      writeSerializedState: () => {}
    }
  })
  const marker = await lstat(join(linkedPath, '.git'))
  store.setWorktreeMeta(hostWorktreeTarget({ id: worktreeId, hostId: 'local' }), {
    hostId: 'local',
    taskFolderRoot: taskRoot,
    taskFolderMembers: [
      {
        memberId: 'repo',
        displayName: 'repo',
        kind: 'git',
        sourcePath: repoPath,
        checkoutPath: mainPath,
        relativePath: 'main',
        repoId: 'repo',
        branch: 'feature/task'
      },
      {
        memberId: 'linked',
        displayName: 'linked',
        kind: 'git',
        sourcePath: linkedSource,
        checkoutPath: linkedPath,
        relativePath: 'linked',
        branch: 'feature/task',
        gitdirPath: (await git(['rev-parse', '--absolute-git-dir'], linkedPath)).trim(),
        gitMarkerInode: `${marker.dev}:${marker.ino}`,
        gitMarkerIdentityOrigin: 'creation'
      }
    ]
  })
  const remove = () =>
    executeWorktreeRemoval(
      { ...createTestContext(repo, () => {}), store },
      { worktreeId },
      store.getRepos()[0],
      'repo',
      mainPath,
      'local'
    )
  const readRow = () => store.getWorktreeMetaForHost(worktreeId, 'local')
  return { taskRoot, mainPath, linkedPath, readTrust, readRow, remove }
}

beforeEach(async () => {
  scratchDir = await realpath(await mkdtemp(join(tmpdir(), 'orca-dead-wt-removal-')))
})

afterEach(async () => {
  duringParentCheck.run = undefined
  vi.unstubAllEnvs()
  pendingWorktreeRemovals.clear()
  failedWorktreeRemovals.clear()
  await closeWorktreeRemovalRecords()
  await removeTree(scratchDir)
})

describe.skipIf(process.platform === 'win32')('executeWorktreeRemoval for dead worktrees', () => {
  it('escapes limbo for a non-empty .git-less worktree without running archive hooks, touching leftover files, or failing on parent git repos', async () => {
    // Put the dead worktree inside a dirty parent git repository to prove preflight does not walk up into it.
    const parentRepoPath = join(scratchDir, 'parent-repo')
    await initRepo(parentRepoPath)
    await writeFile(join(parentRepoPath, 'parent-dirty.txt'), 'dirty parent\n')

    const repoPath = join(scratchDir, 'repo')
    const worktreePath = join(parentRepoPath, 'rd-prod')
    const recordsDir = join(scratchDir, 'records')
    await initRepo(repoPath)
    await git(['worktree', 'add', '-q', worktreePath, '-b', 'feature/nonroot-prod'], repoPath)
    await mkdir(recordsDir, { recursive: true })
    await loadWorktreeRemovalRecords(recordsDir)

    const head = (await git(['rev-parse', 'HEAD'], worktreePath)).trim()
    // Simulate `.git` disappearing while leftover files (including a shared-link-named file) remain.
    await unlink(join(worktreePath, '.git'))
    await writeFile(join(worktreePath, 'keep.txt'), 'preserve me\n')
    const sharedTarget = join(scratchDir, 'shared-env')
    await writeFile(sharedTarget, 'SECRET=1\n')
    await symlink(sharedTarget, join(worktreePath, '.env'))

    const worktreeId = `repo::${worktreePath}`
    const repo = {
      id: 'repo',
      path: repoPath,
      displayName: 'repo',
      badgeColor: '',
      addedAt: 0,
      worktreeSharedPaths: ['.env']
    }
    // Simulate a previous failed removal that pinned this dead prunable row into the sidebar.
    failedWorktreeRemovals.set(worktreeId, {
      worktreeId,
      repoId: 'repo',
      repoPath,
      worktreePath,
      branch: 'feature/nonroot-prod',
      head,
      deleteBranch: true,
      force: false,
      requestedAt: 1_700_000_000_000,
      failure: {
        message: `Failed to delete worktree at ${worktreePath}. fatal: validation failed, cannot remove working tree: '${worktreePath}/.git' does not exist`,
        failedAt: 1_700_000_000_000
      }
    })

    let metadataRemoved = false
    const context = createTestContext(repo, () => {
      metadataRemoved = true
    })

    const accepted = await executeWorktreeRemoval(
      context,
      { worktreeId, force: false },
      repo,
      'repo',
      worktreePath,
      'local'
    )
    const result = await finishAcceptedWorktreeRemoval(accepted, worktreeId, 'local')

    expect(result).toEqual({
      archiveHookSkipped: { reason: 'checkout-missing' },
      branchDeleted: true,
      branchDeleteOutcome: 'deleted'
    })
    expect(metadataRemoved).toBe(true)
    expect(failedWorktreeRemovals.has(worktreeId)).toBe(false)
    expect(
      (await listWorktreesStrict(repoPath)).some((row) =>
        areWorktreePathsEqual(row.path, worktreePath)
      )
    ).toBe(false)
    expect(await git(['branch', '--list', 'feature/nonroot-prod'], repoPath)).toBe('')
    // Unverified non-empty folder and its files/symlinks remain untouched on disk.
    expect(await readFile(join(worktreePath, 'keep.txt'), 'utf8')).toBe('preserve me\n')
    expect(existsSync(join(worktreePath, '.env'))).toBe(true)
  })

  it('never recursively deletes an unverified markerless folder during partial-removal recovery', async () => {
    const repoPath = join(scratchDir, 'repo')
    const worktreePath = join(scratchDir, 'markerless-recovery')
    await initRepo(repoPath)
    await git(
      ['worktree', 'add', '-q', worktreePath, '-b', 'feature/markerless-recovery'],
      repoPath
    )
    const head = (await git(['rev-parse', 'HEAD'], worktreePath)).trim()
    await unlink(join(worktreePath, '.git'))
    await writeFile(join(worktreePath, 'keep.txt'), 'never delete\n')
    await git(['worktree', 'prune'], repoPath)

    const result = await recoverPartialLocalWorktreeRemoval({
      error: new Error('verification listing timed out'),
      force: true,
      leftoverRefusal: null,
      canonicalWorktreePath: worktreePath,
      repoPath,
      localWorktreeGitOptions: {},
      registeredWorktree: { branch: 'refs/heads/feature/markerless-recovery', head },
      deleteBranch: true,
      closeWatcher: async () => {},
      forbidAnyMarker: true
    })

    expect(result).toEqual({
      branchDeleted: true,
      branchDeleteOutcome: 'deleted'
    })
    expect(await readFile(join(worktreePath, 'keep.txt'), 'utf8')).toBe('never delete\n')
  })

  it.runIf(process.platform === 'darwin')(
    'finishes a markerless leftover whose only remaining file is .DS_Store',
    async () => {
      const repoPath = join(scratchDir, 'repo')
      const worktreePath = join(scratchDir, 'dsstore-recovery')
      await initRepo(repoPath)
      await git(['worktree', 'add', '-q', worktreePath, '-b', 'feature/dsstore-recovery'], repoPath)
      const head = (await git(['rev-parse', 'HEAD'], worktreePath)).trim()
      await unlink(join(worktreePath, '.git'))
      for (const name of await readdir(worktreePath)) {
        await unlink(join(worktreePath, name))
      }
      await writeFile(join(worktreePath, '.DS_Store'), 'x')
      await git(['worktree', 'prune'], repoPath)

      const result = await recoverPartialLocalWorktreeRemoval({
        error: Object.assign(new Error('failed to delete worktree: Directory not empty'), {
          code: 255
        }),
        force: false,
        leftoverRefusal: new Error('leftover'),
        canonicalWorktreePath: worktreePath,
        repoPath,
        localWorktreeGitOptions: {},
        registeredWorktree: { branch: 'refs/heads/feature/dsstore-recovery', head },
        deleteBranch: true,
        closeWatcher: async () => {}
      })

      expect(result).toEqual({
        branchDeleted: true,
        branchDeleteOutcome: 'deleted'
      })
      expect(existsSync(worktreePath)).toBe(false)
    }
  )

  it('deletes a gone worktree whose row the scan already dropped, unless its drive may be unplugged', async () => {
    const repoPath = join(scratchDir, 'repo')
    const drivePath = join(scratchDir, 'drive')
    const worktreePath = join(drivePath, 'gone')
    await initRepo(repoPath)
    await git(['worktree', 'add', '-q', worktreePath, '-b', 'feature/gone'], repoPath)
    await git(['worktree', 'remove', worktreePath], repoPath)
    const repo = { id: 'repo', path: repoPath, displayName: 'repo', badgeColor: '', addedAt: 0 }
    const purges: string[] = []
    const remove = (): ReturnType<typeof executeWorktreeRemoval> =>
      executeWorktreeRemoval(
        createTestContext(repo, () => purges.push('purged')),
        { worktreeId: `repo::${worktreePath}` },
        repo,
        'repo',
        worktreePath,
        'local'
      )

    await expect(remove()).resolves.toEqual({ archiveHookSkipped: { reason: 'checkout-missing' } })
    expect(purges).toEqual(['purged'])

    await rmdir(drivePath)
    await expect(remove()).rejects.toThrow('its directory is already gone')
    expect(purges).toEqual(['purged'])
  })

  it('keeps the row, but not the old agent trust, of a checkout recreated while a delete without a row is being proven', async () => {
    const repoPath = join(scratchDir, 'repo')
    const worktreePath = join(scratchDir, 'recreated')
    await initRepo(repoPath)
    await git(['worktree', 'add', '-q', worktreePath, '-b', 'feature/recreated'], repoPath)
    vi.stubEnv('ORCA_USER_DATA_PATH', join(scratchDir, 'user-data'))
    const agentHome = join(scratchDir, 'agent-home')
    const codexConfig = join(agentHome, '.codex', 'config.toml')
    await mkdir(join(agentHome, '.codex'), { recursive: true })
    const readTrust = async () => ({
      antigravity: JSON.parse(
        await readFile(join(agentHome, '.gemini', 'antigravity-cli', 'settings.json'), 'utf8')
      ).trustedWorkspaces,
      codex: [...(await readFile(codexConfig, 'utf8')).matchAll(/^\[projects\."(.*)"\]$/gm)].map(
        ([, path]) => path
      )
    })
    for (const path of [repoPath, worktreePath]) {
      markAntigravityWorkspaceTrusted(path, agentHome)
      await markCodexProjectTrusted(path, [codexConfig])
    }
    expect(await readTrust()).toEqual({
      antigravity: [repoPath, worktreePath],
      codex: [repoPath, worktreePath]
    })
    await git(['worktree', 'remove', worktreePath], repoPath)
    const repo = { id: 'repo', path: repoPath, displayName: 'repo', badgeColor: '', addedAt: 0 }
    const worktreeId = `repo::${worktreePath}`
    const state = getDefaultPersistedState(scratchDir)
    state.repos = [{ ...repo, externalWorktreeVisibility: 'show' }]
    const store = new Store({
      dataFile: join(scratchDir, 'orca-state.json'),
      profileStateAuthority: {
        readSerializedState: () => JSON.stringify(state),
        writeSerializedState: () => {}
      }
    })
    const readRow = () => store.getWorktreeMetaForHost(worktreeId, 'local')
    expect(readRow()).toBeUndefined()

    let discoveredRow: ReturnType<typeof readRow>
    duringParentCheck.run = async () => {
      await git(['worktree', 'add', '-q', worktreePath, 'feature/recreated'], repoPath)
      await listDetectedWorktreesForCapturedRepo(store, store.getRepos()[0], () => true)
      discoveredRow = readRow()
    }
    const result = await executeWorktreeRemoval(
      { ...createTestContext(repo, () => {}), store },
      { worktreeId },
      store.getRepos()[0],
      'repo',
      worktreePath,
      'local'
    )

    expect(discoveredRow).toBeDefined()
    expect(readRow()).toEqual(discoveredRow)
    expect(await readTrust()).toEqual({ antigravity: [repoPath], codex: [repoPath] })
    expect(result).toEqual({ replacementCheckoutAtPath: true })
    expect(existsSync(join(worktreePath, '.git'))).toBe(true)
  })

  it('clears agent trust for a gone main checkout when a linked repository refuses the delete', async () => {
    const workspace = await createRefusedWorkspace()
    await removeTree(workspace.mainPath)

    await expect(workspace.remove()).rejects.toThrow(
      'Companion repositories have uncommitted changes: linked'
    )

    expect(await workspace.readTrust()).toEqual({ antigravity: [], codex: ['/someone/else'] })
    expect(workspace.readRow()?.taskFolderMembers).toHaveLength(2)
    expect(await readFile(join(workspace.linkedPath, 'seed.txt'), 'utf8')).toBe('edited\n')
  })

  it('keeps agent trust on a refused delete while the whole workspace folder is away or is back', async () => {
    const workspace = await createRefusedWorkspace()
    const trusted = {
      antigravity: [workspace.mainPath],
      codex: ['/someone/else', workspace.mainPath]
    }
    const awayPath = join(scratchDir, 'away')
    await rename(workspace.taskRoot, awayPath)

    await expect(workspace.remove()).rejects.toThrow('Could not verify git status')
    expect(await workspace.readTrust()).toEqual(trusted)

    await rename(awayPath, workspace.taskRoot)
    await expect(workspace.remove()).rejects.toThrow(
      'Companion repositories have uncommitted changes: linked'
    )
    expect(await workspace.readTrust()).toEqual(trusted)
  })

  it('refuses archiving a dead worktree whose .git link is missing', async () => {
    const repoPath = join(scratchDir, 'repo')
    const worktreePath = join(scratchDir, 'dead-archive')
    await initRepo(repoPath)
    await git(['worktree', 'add', '-q', worktreePath, '-b', 'feature/dead-archive'], repoPath)
    await unlink(join(worktreePath, '.git'))
    await writeFile(join(worktreePath, 'keep.txt'), 'leftover\n')

    const repo = { id: 'repo', path: repoPath, displayName: 'repo', badgeColor: '', addedAt: 0 }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test store provides repo lookups read by resolveArchivableCheckout.
    const store = Object.assign({} as RuntimeStore, {
      getRepos: () => [repo],
      getRepo: () => repo,
      getWorktreeMeta: () => undefined,
      getSettings: () => ({})
    })

    await expect(
      resolveArchivableCheckout(
        store,
        { id: `repo::${worktreePath}`, repoId: 'repo', path: worktreePath },
        'local'
      )
    ).rejects.toThrow('Only a linked Git worktree that is still on disk can be archived.')
  })

  it('drops a stale markerless Delete-failed record when a live checkout replaces the same branch and HEAD', async () => {
    const repoPath = join(scratchDir, 'repo')
    const worktreePath = join(scratchDir, 'replaced-same-branch')
    await initRepo(repoPath)
    await git(['worktree', 'add', '-q', worktreePath, '-b', 'feature/recreated'], repoPath)
    const head = (await git(['rev-parse', 'HEAD'], worktreePath)).trim()

    const worktreeId = `repo::${worktreePath}`
    failedWorktreeRemovals.set(worktreeId, {
      worktreeId,
      repoId: 'repo',
      repoPath,
      worktreePath,
      branch: 'feature/recreated',
      head,
      deleteBranch: true,
      force: false,
      requestedAt: 1_700_000_000_000,
      failure: { message: 'old failure', failedAt: 1_700_000_000_000 }
    })

    const rows = await withUnregisteredRemovalCheckouts('repo', [
      {
        path: worktreePath,
        head,
        branch: 'refs/heads/feature/recreated',
        isBare: false,
        isMainWorktree: false
      }
    ])

    expect(rows[0]?.removalError).toBeUndefined()
    expect(failedWorktreeRemovals.has(worktreeId)).toBe(false)
  })
})
