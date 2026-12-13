import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as NodeFs from 'node:fs'
import type * as NodeFsPromises from 'node:fs/promises'
import type * as DistroGate from '../discovery/wsl-background-distro-gate'
import type { IpcHandleListener } from '../../ipc/lazy-ipc-handle-group'

type RunResult = { code: number; timedOut: boolean; stdout: string }

type ScanState = { scanGates: unknown[]; oldDistroWoken: boolean | null }

const state = vi.hoisted(() => ({
  readState: vi.fn(async (_distro: string): Promise<'running' | 'stopped'> => 'stopped'),
  runProcess: vi.fn(async (_request: unknown): Promise<RunResult> => ({
    code: 0,
    timedOut: false,
    stdout: ''
  })),
  // What Windows answers for the drive root when a user act reads it.
  driveRoot: '\\\\wsl.localhost\\orca-qa-own',
  folderStatus: vi.fn(async () => ({ status: 'ok' })),
  envReady: vi.fn(async () => undefined),
  realpath: vi.fn(async (path: string) => path)
}))
const scan: ScanState = { scanGates: [], oldDistroWoken: null }

vi.mock('../discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroGate>()),
  readWslDistroRunningState: state.readState
}))
vi.mock('@orca/process-host', () => ({ runProcess: state.runProcess }))
vi.mock('@orca/process-host/windows-system-binary', () => ({ windowsPowerShellPath: () => 'ps' }))
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  const realpath = Object.assign(actual.realpath, {
    native: (_root: string, done: (error: Error | null, real: string) => void) =>
      done(null, state.driveRoot)
  })
  return { ...actual, realpath }
})
vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof NodeFsPromises>()),
  realpath: state.realpath
}))
vi.mock('../../ipc/worktrees/listing/worktree-host-ownership', () => ({
  findExactRepoOwner: () => ({ id: 'repo-1', path: 'L:\\src\\app', kind: 'git' }),
  isCapturedRepoCurrent: () => true
}))
vi.mock('../../workspaces/execution-host/project-runtime-git-options', () => ({
  getLocalProjectWorktreeGitOptions: () => ({ wslDistro: 'Ubuntu' })
}))
// The scan's own gate: what it would see inside the user act.
vi.mock('../../ipc/worktrees/listing/detected-provider-listing', () => ({
  listDetectedWorktreesForCapturedRepo: async () => {
    const gate = await import('./wsl-unc-access-gate')
    const { isWslUserActFor } = await import('../discovery/wsl-user-act-scope')
    scan.oldDistroWoken = isWslUserActFor('orca-qa-own')
    scan.scanGates.push(await gate.blockedWslDistroForPath('L:\\src\\app', 'Ubuntu'))
  }
}))
vi.mock('../../ipc/worktrees/removal/registered-worktree-roots-cache', () => ({
  resolveRegisteredWorktreePath: async (path: string) => path
}))
vi.mock('../../ipc/worktrees/local-worktree-runtime-options', () => ({
  getLocalGitOptionsForRegisteredWorktree: () => ({ wslDistro: 'Ubuntu' }),
  getLocalRepoForRegisteredWorktree: () => null,
  getLocalGitOptionsForRepo: () => ({ wslDistro: 'Ubuntu' })
}))
vi.mock('electron', () => ({ ipcMain: { handle: () => undefined } }))
vi.mock('../../ipc/filesystem/source-control/filesystem-git-history-handlers', () => ({
  registerFilesystemGitHistoryHandlers: () => undefined
}))
vi.mock('../../providers/execution-host-provider-dispatch', () => ({
  requireReachableGitRoute: () => undefined
}))
// The status read reports which distros its user act may start.
vi.mock('../../git/source-control/status/status-read', () => ({
  getStatus: async () => {
    const { isWslUserActFor } = await import('../discovery/wsl-user-act-scope')
    return ['orca-qa-own', 'Ubuntu'].filter((distro) => isWslUserActFor(distro))
  }
}))
vi.mock('../../../shared/folder-workspaces/folder-workspace-execution-host', () => ({
  resolveQualifiedFolderWorkspaceResult: () => ({
    kind: 'selected',
    value: { workspace: { folderPath: 'L:\\src\\app' }, hostId: 'local' }
  })
}))
vi.mock('../../project-groups/folder-workspace-path-status', () => ({
  assertFolderWorkspacePathUsable: () => undefined,
  getFolderWorkspacePathStatus: state.folderStatus,
  getResolvedFolderWorkspacePathStatus: state.folderStatus
}))
vi.mock('../../git/repositories/discovery/repo-detection', () => ({
  inspectGitRepoAccessAsync: async () => ({ isRepo: true })
}))
vi.mock('../../git/command-runner/host-routing/windows-host-git-environment', () => ({
  awaitWindowsHostGitEnvironmentReady: state.envReady
}))

const platform = process.platform
const SHARE = '\\\\wsl.localhost\\orca-qa-own'

// The status handlers' import graph is large; transform it once so each test's fresh import is quick.
beforeAll(async () => {
  await import('../../ipc/filesystem/source-control/filesystem-git-status-handlers')
}, 30_000)

beforeEach(async () => {
  vi.resetModules()
  state.readState.mockReset().mockResolvedValue('stopped')
  state.runProcess.mockResolvedValue({ code: 0, timedOut: false, stdout: `L||${SHARE}` })
  state.driveRoot = SHARE
  scan.scanGates = []
  scan.oldDistroWoken = null
  state.folderStatus.mockClear()
  state.envReady.mockClear()
  state.realpath.mockClear()
  Object.defineProperty(process, 'platform', { value: 'win32' })
  // As main's Windows startup does: the gate's mapped-drive checks.
  const checks = await import('./wsl-mapped-drive-check-install')
  checks.installMainWslMappedDriveChecks()
  const lastKnown = await import('./wsl-mapped-drive-last-known')
  lastKnown.seedWslMappedDriveAnswers([{ letter: 'L', share: SHARE, at: 1, lookup: 'read' }])
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
})

describe('Start distro and scan on a WSL-mapped drive', () => {
  it("covers both the drive's distro and the one its Git runs in", async () => {
    const { scanWorktreesStartingWslDistro } =
      await import('../../ipc/worktrees/listing/wsl-distro-starting-scan')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every store read is mocked.
    await scanWorktreesStartingWslDistro({} as never, 'repo-1')
    expect(scan.scanGates).toEqual([null])
    expect(scan.oldDistroWoken).toBe(true)
  })

  it('re-reads a remapped drive first, so the old distro is not woken', async () => {
    state.driveRoot = '\\\\nas\\projects'
    const { scanWorktreesStartingWslDistro } =
      await import('../../ipc/worktrees/listing/wsl-distro-starting-scan')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every store read is mocked.
    await scanWorktreesStartingWslDistro({} as never, 'repo-1')
    expect(scan.oldDistroWoken).toBe(false)
  })
})

describe('a Retry that wakes a path on a WSL-mapped drive', () => {
  const wokenFor = async (): Promise<string[]> => {
    const gate = await import('./wsl-unc-access-gate')
    const { isWslUserActFor } = await import('../discovery/wsl-user-act-scope')
    return gate.guardWslUncPathAccess(
      'L:\\src\\app',
      async () => ['orca-qa-own', 'Ubuntu'].filter((distro) => isWslUserActFor(distro)),
      { wake: true, wslDistro: 'Ubuntu' }
    )
  }

  it("may start both the drive's distro and its Git's", async () => {
    expect(await wokenFor()).toEqual(['orca-qa-own', 'Ubuntu'])
  })

  it('re-reads a remapped drive first, so only the Git distro may start', async () => {
    state.driveRoot = '\\\\nas\\projects'
    expect(await wokenFor()).toEqual(['Ubuntu'])
  })
})

describe('a Git status or diff the user opens on a WSL-mapped drive', () => {
  it("may start both the drive's distro and its Git's", async () => {
    const { readWorktreeGitUnlessWslStopped } =
      await import('../../ipc/filesystem/source-control/wsl-gated-worktree-git-read')
    const { isWslUserActFor } = await import('../discovery/wsl-user-act-scope')
    const woken = await readWorktreeGitUnlessWslStopped(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every store read is mocked.
      {} as never,
      'L:\\src\\app',
      true,
      async () => ['orca-qa-own', 'Ubuntu'].filter((distro) => isWslUserActFor(distro))
    )
    expect(woken).toEqual(['orca-qa-own', 'Ubuntu'])
  })

  it('re-reads a remapped drive first, so only the Git distro may start', async () => {
    state.driveRoot = '\\\\nas\\projects'
    const { wslWakeDistrosForWorktree } =
      await import('../../ipc/filesystem/source-control/wsl-gated-worktree-git-read')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every store read is mocked.
    expect(await wslWakeDistrosForWorktree({} as never, 'L:\\src\\app')).toEqual(['Ubuntu'])
  })

  it("the active workspace's first status may start both distros", async () => {
    const handlers = new Map<string, IpcHandleListener>()
    const { registerFilesystemGitStatusHandlers } =
      await import('../../ipc/filesystem/source-control/filesystem-git-status-handlers')
    const context = {
      store: {},
      gitStatusCancellations: { begin: () => null, finish: () => undefined }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these.
    await registerFilesystemGitStatusHandlers(context as never, {
      handle: (channel, listener) => handlers.set(channel, listener)
    })
    const status = await handlers.get('git:status')?.(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler only keys cancellations by it.
      {} as never,
      { worktreePath: 'L:\\src\\app', wakeWslDistro: true }
    )
    expect(status).toEqual(['orca-qa-own', 'Ubuntu'])
  })
})

describe('other sites on a WSL-mapped drive', () => {
  it("holds a folder workspace's launch restore, live shell or not, as a \\\\wsl.localhost one", async () => {
    const { assertFolderWorkspacePtyPathUsable } = await import('../../ipc/pty/host-env/spawn-cwd')
    const store = { getFolderWorkspaces: () => [], getProjectGroups: () => [], getRepos: () => [] }
    await expect(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resolution is mocked.
      assertFolderWorkspacePtyPathUsable(store as never, 'folder:f1', true)
    ).rejects.toThrow(/orca-qa-own/)
    expect(state.folderStatus).not.toHaveBeenCalled()
  })

  it("nested-repo discovery does not realpath it or wait on the host's Git", async () => {
    const { scanNestedRepos } = await import('../../project-groups/nested-repo-discovery')
    const scan = await scanNestedRepos({ path: 'L:\\src\\app' })
    expect(scan.selectedPathKind).toBe('git_repo')
    expect(state.envReady).not.toHaveBeenCalled()
    expect(state.realpath).not.toHaveBeenCalled()
  })
})
