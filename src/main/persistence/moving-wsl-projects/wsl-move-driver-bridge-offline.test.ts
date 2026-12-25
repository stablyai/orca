// Slice 10: with the bridge offline, Move is the way out of an offline project, so the run itself
// must still read it. Everything outside the run keeps refusing it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WslMoveDriverDeps } from './execution/wsl-move-driver-ports'
import type { WslMoveProgressEvent } from '../../../shared/wsl-move/wsl-move-driver-types'

const REPO = '\\\\wsl.localhost\\Ubuntu\\home\\u\\p'
// What the run's pause saw when it read the project through the guard.
const reads = vi.hoisted((): string[] => [])
const journalSleptWslMove = vi.hoisted(() => vi.fn())

vi.mock('./execution/wsl-move-driver-plan', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  prepareWslMove: async () => ({
    host: { environmentId: 'env-1', name: 'Ubuntu' },
    plan: { distro: 'Ubuntu', mappedDrives: [] },
    exported: {},
    scope: { workspaceIds: [`repo-1::${REPO}`], workspaceKeys: new Set() },
    blockers: []
  })
}))
vi.mock('./execution/wsl-move-driver-pause', async () => {
  const { assertWslBridgePathOnline } = await import('../../wsl/host-lifecycle/wsl-bridge-offline')
  return {
    pauseWslMoveScope: async () => {
      try {
        assertWslBridgePathOnline(REPO)
        reads.push('read')
      } catch (error) {
        reads.push(error instanceof Error ? error.name : String(error))
        throw error
      }
      return { panes: [] }
    }
  }
})
vi.mock('./terminal-state/wsl-move-slept-scrollback', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readSleptScrollback: async () => ({ buffers: new Map(), problems: [], dispose: () => {} })
}))
vi.mock('./execution/wsl-move-driver-journal', () => ({ journalSleptWslMove }))
vi.mock('../../wsl/discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isWslDistroRunningForBackgroundWork: async () => true
}))

const { moveProjectsToWslHost } = await import('./wsl-move-driver')
const {
  assertWslBridgePathOnline,
  noteWslBridgeOffline,
  resetWslBridgeOfflineForTests,
  setWslBridgeOfflineProjectRoots,
  WslBridgeOfflineError
} = await import('../../wsl/host-lifecycle/wsl-bridge-offline')

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!

describe('a move of an offline bridge project', () => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    setWslBridgeOfflineProjectRoots(() => [REPO])
    noteWslBridgeOffline(true)
    reads.length = 0
    journalSleptWslMove.mockReset()
    journalSleptWslMove.mockResolvedValue({ outcome: 'refused', code: 'wsl_move_cancelled' })
  })
  afterEach(() => {
    Object.defineProperty(process, 'platform', platform)
    resetWslBridgeOfflineForTests()
  })

  it('reads the project through the guard inside the run, which stays refused outside it', async () => {
    // Control: outside a move, the guard refuses the offline project.
    expect(() => assertWslBridgePathOnline(REPO)).toThrow(WslBridgeOfflineError)
    const events: WslMoveProgressEvent[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the run reads only these before its journal.
    const deps = {
      newMigrationId: () => 'move-1',
      now: () => new Date(0),
      progress: (event: WslMoveProgressEvent) => events.push(event),
      resumePausedWorkspaces: () => {},
      sessionFocus: () => ({
        activeWorktreeId: null,
        activeWorkspaceKey: null,
        activeWorkspaceExecutionHostId: null
      })
    } as unknown as WslMoveDriverDeps
    await moveProjectsToWslHost(deps, { distro: 'Ubuntu' })
    expect(reads).toEqual(['read'])
    // The run reached its journal, not a put-back for the offline refusal.
    expect(journalSleptWslMove).toHaveBeenCalledOnce()
    expect(events.at(-1)).toMatchObject({
      result: { outcome: 'refused', code: 'wsl_move_cancelled' }
    })
    expect(() => assertWslBridgePathOnline(REPO)).toThrow(WslBridgeOfflineError)
  })
})
