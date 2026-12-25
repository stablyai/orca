// What stops a move between its last check and the commit request.
import { expect, it, vi } from 'vitest'
import type { WslMoveDriverDeps } from './execution/wsl-move-driver-ports'

const CUTOVER = {
  migrationId: 'move-1',
  startedAt: 0,
  manifestSha256: 'sha',
  phase: 'quiesced',
  manifest: { source: { distro: 'Ubuntu' } }
}
const commitWslMove = vi.hoisted(() => vi.fn())
const advanceWslMove = vi.hoisted(() => vi.fn())

vi.mock('./execution/wsl-move-driver-plan', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  prepareWslMove: async () => ({
    host: { environmentId: 'env-1', name: 'Ubuntu', catalog: {} },
    plan: { distro: 'Ubuntu', mappedDrives: [] },
    exported: {},
    scope: { workspaceIds: [], workspaceKeys: new Set() },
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
  advanceWslMove,
  commitWslMove
}))
vi.mock('./cutover-recovery/wsl-move-reset', () => ({
  resetWslMoveToZero: async () => ({ outcome: 'reset' })
}))

const { moveProjectsToWslHost } = await import('./wsl-move-driver')

function moveDeps(ports: object): WslMoveDriverDeps {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the run reads only these on this path.
  return {
    newMigrationId: () => 'move-1',
    now: () => new Date(0),
    progress: () => {},
    resumePausedWorkspaces: () => {},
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
    quiesce: { proveExited: async () => ({ verdict: 'exited' }) },
    ...ports
  } as unknown as WslMoveDriverDeps
}

// A chat can start its agent again under the fence, which stops only terminals.
it('puts the move back, naming the chat, when one works again before the commit', async () => {
  const deps = moveDeps({
    gateInputs: async () => ({
      chats: [{ sessionId: 'chat-1', workspaceId: 'w-1', title: 'Fix tests', state: 'working' }]
    })
  })
  await expect(moveProjectsToWslHost(deps, { distro: 'Ubuntu' })).resolves.toMatchObject({
    outcome: 'refused',
    code: 'wsl_move_terminals_blocked',
    blockers: [{ kind: 'agent-working', chats: [{ sessionId: 'chat-1', title: 'Fix tests' }] }]
  })
  expect(commitWslMove).not.toHaveBeenCalled()
})

it('puts the move back when the unsaved edits cannot be kept for the host', async () => {
  const deps = moveDeps({
    gateInputs: async () => ({ chats: [], terminals: [] }),
    keepUnsavedEdits: () => {
      throw new Error('disk full')
    }
  })
  await expect(moveProjectsToWslHost(deps, { distro: 'Ubuntu' })).resolves.toMatchObject({
    outcome: 'reset',
    detail: 'disk full'
  })
  // From `blobs-transferred` on, only the host could prove that nothing was committed.
  expect(advanceWslMove).not.toHaveBeenCalled()
  expect(commitWslMove).not.toHaveBeenCalled()
})
