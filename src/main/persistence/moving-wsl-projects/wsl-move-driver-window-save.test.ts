// Before the commit the windows save what was typed; what cannot be saved stops the move.
import { beforeEach, expect, it, vi } from 'vitest'
import type {
  WslMoveUnsavedFile,
  WslMoveWindowSave
} from '../../../shared/wsl-move/wsl-move-typing-lock'
import type { WslMoveDriverDeps } from './execution/wsl-move-driver-ports'
import { setWslMoveReloadableWindows } from './quiescence/wsl-move-window-write-hold'

const CUTOVER = {
  migrationId: 'move-1',
  startedAt: 0,
  manifestSha256: 'sha',
  phase: 'quiesced',
  manifest: { source: { distro: 'Ubuntu' } }
}
const commitWslMove = vi.hoisted(() => vi.fn())

vi.mock('./execution/wsl-move-driver-plan', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  prepareWslMove: async () => ({
    host: { environmentId: 'env-1', name: 'Ubuntu', catalog: {} },
    plan: { distro: 'Ubuntu', mappedDrives: [] },
    exported: {},
    scope: { workspaceIds: ['w-1'], workspaceKeys: new Set() },
    blockers: []
  })
}))
vi.mock('./execution/wsl-move-driver-pause', () => ({
  pauseWslMoveScope: async () => ({ panes: [] })
}))
vi.mock('./terminal-state/wsl-move-slept-scrollback', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readSleptScrollback: async () => ({ buffers: new Map(), problems: [], dispose: () => {} })
}))
vi.mock('./execution/wsl-move-driver-journal', () => ({
  journalSleptWslMove: async () => CUTOVER
}))
vi.mock('./quiescence/wsl-move-quiesce', () => ({
  quiesceWslMove: async () => ({ outcome: 'quiesced', cutover: CUTOVER })
}))
vi.mock('./execution/wsl-move-driver-transfer', () => ({
  stageWslMove: async () => CUTOVER,
  collectWslMoveBlobs: async () => ({ descriptors: [] }),
  wslMoveCopyBytes: () => ({ snapshotBytes: 0, bytesTotal: 0 }),
  sendWslMoveBlobs: async () => {},
  advanceWslMove: () => CUTOVER,
  commitWslMove
}))
vi.mock('./cutover-recovery/wsl-move-reset', () => ({
  resetWslMoveToZero: async () => ({ outcome: 'reset' })
}))

const { moveProjectsToWslHost } = await import('./wsl-move-driver')

const unlock = vi.fn()
beforeEach(() => {
  commitWslMove.mockClear()
  unlock.mockClear()
})

function openWindow(save: WslMoveWindowSave): void {
  setWslMoveReloadableWindows(() => [
    {
      isDestroyed: () => false,
      reload: () => {},
      lockAndSave: async () => save,
      unlock,
      allowUnload: () => () => {},
      onLoadedOrGone: () => () => {}
    }
  ])
}

function driverDeps(): WslMoveDriverDeps {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the run reads only these on this path.
  return {
    newMigrationId: () => 'move-1',
    now: () => new Date(0),
    progress: () => {},
    sessionFocus: () => ({
      activeWorktreeId: null,
      activeWorkspaceKey: null,
      activeWorkspaceExecutionHostId: null
    }),
    userDataPath: '/nowhere',
    exportManifest: () => ({
      manifest: { manifestSha256: 'sha' },
      blockers: [],
      automationsToReenable: []
    }),
    holdsUnsavedText: ({ path }: WslMoveUnsavedFile) => path === 'kept.md',
    quiesce: { proveExited: async () => ({ verdict: 'exited' }) },
    gateInputs: async () => ({ chats: [] })
  } as unknown as WslMoveDriverDeps
}

it('goes back, and unlocks, when a window does not save', async () => {
  openWindow({ saved: false, unsavedFiles: [] })
  await expect(moveProjectsToWslHost(driverDeps(), { distro: 'Ubuntu' })).resolves.toMatchObject({
    outcome: 'refused',
    code: 'wsl_move_pause_failed',
    detail: 'window-not-saved'
  })
  expect(commitWslMove).not.toHaveBeenCalled()
  expect(unlock).toHaveBeenCalled()
})

it('goes back, naming the files, when unsaved text would not outlive the reload', async () => {
  const file = (worktreeId: string, path: string, inSession = true): WslMoveUnsavedFile => ({
    worktreeId,
    fileKey: path,
    path,
    inSession
  })
  openWindow({
    saved: true,
    unsavedFiles: [
      file('w-1', 'kept.md'),
      file('w-1', 'opened-during-copy.md'),
      file('w-2', 'another-project.md'),
      file('w-2', 'edited-diff.ts', false)
    ]
  })
  await expect(moveProjectsToWslHost(driverDeps(), { distro: 'Ubuntu' })).resolves.toMatchObject({
    outcome: 'refused',
    code: 'wsl_move_scope_changed',
    reasons: ['opened-during-copy.md', 'edited-diff.ts']
  })
  expect(commitWslMove).not.toHaveBeenCalled()
  expect(unlock).toHaveBeenCalled()
})
