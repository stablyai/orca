import { win32 } from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as NodeFs from 'node:fs'
import type * as NodeFsPromises from 'node:fs/promises'
import type * as NodePath from 'node:path'
import type * as DistroGate from '../discovery/wsl-background-distro-gate'
import type { Repo } from '../../../shared/repository/repo-types'

// Each launch-time site below would read `L:\…`; a read of a share mapped to a stopped distro boots it.
const { existsSync, stat, lstat, realpath, resolveCommonDir } = vi.hoisted(() => ({
  existsSync: vi.fn(() => false),
  stat: vi.fn(async () => ({ isDirectory: () => true })),
  lstat: vi.fn(async () => ({ isDirectory: () => true, isSymbolicLink: () => false })),
  realpath: vi.fn(async (path: string) => path),
  resolveCommonDir: vi.fn(async () => null)
}))

vi.mock('node:fs', async (importOriginal) => ({
  ...(await importOriginal<typeof NodeFs>()),
  existsSync
}))
vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof NodeFsPromises>()),
  stat,
  lstat,
  realpath
}))
// Windows path rules, so a drive-letter path counts as absolute on any test host.
vi.mock('node:path', async (importOriginal) => ({
  ...(await importOriginal<typeof NodePath>()),
  isAbsolute: (path: string) => win32.isAbsolute(path)
}))
vi.mock('../discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroGate>()),
  readWslDistroRunningState: async () => 'stopped'
}))
// The classifier's re-check still finds the drive mapped into WSL.
vi.mock('@orca/process-host', () => ({
  runProcess: async () => ({
    code: 0,
    timedOut: false,
    stdout: 'L||\\\\wsl.localhost\\orca-qa-own'
  })
}))
vi.mock('@orca/process-host/windows-system-binary', () => ({ windowsPowerShellPath: () => 'ps' }))
vi.mock('../../ipc/worktrees/creation/worktree-common-git-directory', () => ({
  resolveWorktreeCommonGitDirectory: resolveCommonDir
}))
vi.mock('../../workspaces/execution-host/project-runtime-git-options', () => ({
  getWorktreeMirrorDistro: () => undefined
}))

const platform = process.platform
// Any nonzero time long past the GC grace.
const OLD = 1

function repo(kind: Repo['kind'] = 'git'): Repo {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these sites read only id, path and kind.
  return { id: 'repo-1', path: 'L:\\src\\app', displayName: 'app', kind } as Repo
}

beforeEach(async () => {
  vi.resetModules()
  for (const spy of [existsSync, stat, lstat, realpath, resolveCommonDir]) {
    spy.mockClear()
  }
  Object.defineProperty(process, 'platform', { value: 'win32' })
  const lastKnown = await import('./wsl-mapped-drive-last-known')
  lastKnown.seedWslMappedDriveAnswers([
    { letter: 'L', share: '\\\\wsl.localhost\\orca-qa-own', at: 1, lookup: 'read' }
  ])
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
})

describe('launch-time sites for a project on a WSL-mapped drive letter', () => {
  it('stale-metadata GC does not stat the drive', async () => {
    const { gcStaleWorktreeMeta } =
      await import('../../persistence/tracking-repos/worktree-metadata-normalization')
    const key = 'repo-1::L:\\src\\app-wt'
    const state = {
      repos: [repo()],
      worktreeMeta: { [key]: { createdAt: OLD, lastActivityAt: OLD } },
      worktreeLineageById: {},
      workspaceLineageByChildKey: {}
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: GC reads only these fields.
    expect(gcStaleWorktreeMeta(state as never)).toBe(0)
    expect(existsSync).not.toHaveBeenCalled()
  })

  it('the folder-to-Git upgrade does not probe it', async () => {
    const { isFolderRepoGitUpgradeCandidate } =
      await import('../../ipc/worktrees/listing/lazy-folder-repo-git-upgrade')
    expect(isFolderRepoGitUpgradeCandidate(repo('folder'))).toBe(false)
  })

  it('the base-directory watcher does not stat or resolve it', async () => {
    const { buildWorktreeBaseDirectoryWatchTargets } =
      await import('../../ipc/worktrees/creation/worktree-base-directory-watch-targets')
    const store = { getSettings: () => ({}), getRepos: () => [repo()] }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the builder reads only these.
    expect((await buildWorktreeBaseDirectoryWatchTargets(store as never)).size).toBe(0)
    expect(stat).not.toHaveBeenCalled()
    expect(resolveCommonDir).not.toHaveBeenCalled()
  })

  it('authoritative pruning does not probe its worktrees', async () => {
    const { pruneMetadataMissingFromAuthoritativeLocalScan } =
      await import('../../ipc/worktrees/listing/authoritative-local-worktree-metadata-pruning')
    const { getLocalWorktreeScanGeneration } =
      await import('../../workspaces/catalog/local-worktree-scan-generation')
    const pathsExist = vi.fn(async () => new Map<string, boolean>())
    const store = {
      getRepos: () => [repo()],
      pruneSessionlessMissingLocalWorktreeMetadataForRepo: () => [],
      getProfileStorageDirectory: () => 'unused'
    }
    await pruneMetadataMissingFromAuthoritativeLocalScan({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: pruning stops before any other store read.
      store: store as never,
      repo: repo(),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the path is read.
      gitWorktrees: [{ path: 'L:\\src\\app' } as never],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only repo and metadata are read.
      scan: { repo: repo(), metadata: [{ worktreeId: 'repo-1::L:\\src\\gone' }] } as never,
      scanGeneration: getLocalWorktreeScanGeneration('repo-1'),
      platform: 'win32',
      pathsExistOrAreUnverifiable: pathsExist
    })
    expect(pathsExist).not.toHaveBeenCalled()
  })

  it('missing-worktree pruning does not take its worktrees as candidates', async () => {
    const { isValidCandidateId } =
      await import('../../persistence/tracking-repos/missing-local-worktree-metadata-pruning')
    expect(isValidCandidateId('repo-1', 'repo-1::L:\\src\\gone', 'win32')).toBe(false)
  })

  it('AI Vault scope resolution does not realpath it', async () => {
    const { resolveAiVaultScopeRealPaths } =
      await import('../../ai-vault/scope/session-scope-real-paths')
    await resolveAiVaultScopeRealPaths(['L:\\src\\app'])
    expect(realpath).not.toHaveBeenCalled()
  })

  it('a restored Windows terminal on the drive is held before its cwd is probed', async () => {
    const { resolvePtySpawnStartupTarget } =
      await import('../../ipc/pty/host-env/spawn-startup-target')
    const target = resolvePtySpawnStartupTarget({
      worktreeId: undefined,
      sessionId: 'session-1',
      shellOverride: undefined,
      cwd: 'L:\\src\\app',
      preAdopted: false,
      getSettings: () => ({ terminalWindowsShell: 'powershell.exe' }),
      resolveStartupCwd: (_id, cwd, fallback) =>
        cwd && (!fallback || fallback.directoryExists(cwd)) ? cwd : undefined,
      projectRuntimeSource: { kind: 'sent', projectRuntime: undefined },
      wslStartHold: { wslPassiveRestore: true, sessionId: 'session-1' }
    })
    await expect(target).rejects.toThrow(/orca-qa-own/)
    expect(stat).not.toHaveBeenCalled()
  })
})

describe('background sweeps for a project on a WSL-mapped drive letter', () => {
  // Why: the sweep's first cold import alone can outlast a test's timeout.
  beforeAll(async () => {
    await import('../../workspaces/cleanup/chat-history/deleted-workspace-folders')
  }, 30_000)

  const onDrive = (calls: unknown[][]): unknown[] =>
    calls.filter(([path]) => typeof path === 'string' && path.startsWith('L:'))

  it('the chat-history sweep never touches it, and never counts it deleted', async () => {
    const folders = await import('../../workspaces/cleanup/chat-history/deleted-workspace-folders')
    const store = {
      getRepos: () => [repo()],
      getFolderWorkspaces: () => [{ folderPath: 'L:\\home\\qa\\repo' }],
      getAllWorktreeMeta: () => ({ 'repo-1::L:\\src\\wt': {} }),
      getSettings: () => ({ workspaceDir: 'L:\\ws', nestWorkspaces: true })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sweep reads only these.
    const listed = await folders.readListedFolders(store as never, undefined, null)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sweep reads only these.
    await folders.readWorkspaceParents(store as never, listed, undefined, null)
    // Can't tell, never deleted: a chat in the drive is kept.
    expect(await folders.goneFolderOf('L:\\home\\qa\\repo\\gone')).toBeNull()
    expect(onDrive([...stat.mock.calls, ...lstat.mock.calls, ...realpath.mock.calls])).toEqual([])
  })

  it('terminal-history GC does not probe its deleted worktree or repo', async () => {
    const { createStillGoneCheck } =
      await import('../../pty/history/terminal-history-session-folder-gc')
    const isStillGone = createStillGoneCheck({
      localRepoPaths: new Map([['repo-1', 'L:\\src\\app']]),
      liveSessionIds: new Set(),
      referencedSessionIds: () => new Set(),
      liveWorktreeIds: new Set(),
      goneByWorktreeId: new Map(),
      mountProofByParentKey: new Map(),
      candidates: []
    })
    expect(await isStillGone('repo-1::L:\\src\\wt')).toBe(false)
    // Its worktree elsewhere: the repo itself is still never probed.
    expect(await isStillGone('repo-1::C:\\wt\\gone')).toBe(false)
    // A repo elsewhere with a worktree (and a live sibling) in the drive: still never probed.
    const besideLocalRepo = createStillGoneCheck({
      localRepoPaths: new Map([['repo-2', 'C:\\src\\app']]),
      liveSessionIds: new Set(),
      referencedSessionIds: () => new Set(),
      liveWorktreeIds: new Set(['repo-2::L:\\src\\live']),
      goneByWorktreeId: new Map(),
      mountProofByParentKey: new Map(),
      candidates: []
    })
    expect(await besideLocalRepo('repo-2::L:\\src\\wt')).toBe(false)
    expect(onDrive([...stat.mock.calls, ...lstat.mock.calls])).toEqual([])
  })
})
