import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => {
  const order: string[] = []
  return {
    handlers: new Map<string, (...args: unknown[]) => unknown>(),
    acceptNewWork: true,
    optedIn: true,
    moving: new Set<string>(),
    running: true,
    order,
    repair: vi.fn(async () => ({ outcome: 'repaired', repaired: 1 }))
  }
})

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, listener: (...args: unknown[]) => unknown) =>
      state.handlers.set(channel, listener),
    removeHandler: (channel: string) => state.handlers.delete(channel)
  }
}))

vi.mock('../../wsl/host-lifecycle/wsl-host-gate', () => ({
  wslHostsAcceptNewWork: () => state.acceptNewWork,
  wslHostsOptedIn: () => state.optedIn
}))

vi.mock('../../persistence/moving-wsl-projects/orchestration/wsl-move-running-moves', () => ({
  isWslMoveRunning: (distro: string) => state.moving.has(distro)
}))

// Windows ports: the real ones are empty off Windows, which would refuse every call here.
vi.mock('./wsl-move-mapped-drive-ports', () => ({
  wslMoveMappedDrivePorts: () => ({ driveShares: {} })
}))

vi.mock('../../wsl/discovery/wsl-background-distro-gate', () => ({
  isWslDistroRunning: async () => {
    state.order.push('running-check')
    return state.running
  }
}))

vi.mock('../../persistence/moving-wsl-projects/manifest-scope/wsl-move-mapped-drives', () => ({
  readWslMoveMappedDrives: async () => {
    state.order.push('drive-read')
    return {
      mappedDrives: [{ letter: 'W', share: '\\\\wsl.localhost\\Ubuntu' }],
      unansweredDrives: [],
      unknownLetters: []
    }
  }
}))

vi.mock('../../persistence/moving-wsl-projects/manifest-scope/wsl-move-worktree-repair', () => ({
  repairWslMoveWindowsGitWorktrees: state.repair
}))

import {
  registerWslMoveWorktreeRepairHandler,
  WSL_MOVE_WORKTREE_REPAIR_CHANNEL
} from './wsl-move-worktree-repair-handler'

const MAIN_WINDOW = 7
const store = {
  getSettings: () => ({}),
  getRepos: () => [
    { id: 'app', path: 'W:\\home\\me\\app', displayName: 'app', badgeColor: '#000', addedAt: 0 }
  ]
}

const call = (senderId: number, request: unknown = { distro: 'Ubuntu', repoId: 'app' }) =>
  state.handlers.get(WSL_MOVE_WORKTREE_REPAIR_CHANNEL)!({ sender: { id: senderId } }, request)

describe('the move dialog’s Repair IPC', () => {
  beforeEach(() => {
    state.acceptNewWork = true
    state.optedIn = true
    state.moving.clear()
    state.running = true
    state.order = []
    state.repair.mockClear()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only getSettings and getRepos.
    registerWslMoveWorktreeRepairHandler(store as never, (id) => id === MAIN_WINDOW)
  })

  it('repairs a local repo from the main window with the drives read now', async () => {
    expect(await call(MAIN_WINDOW)).toEqual({ outcome: 'repaired', repaired: 1 })
    expect(state.repair).toHaveBeenCalledWith(expect.anything(), {
      repoPath: 'W:\\home\\me\\app',
      distro: 'Ubuntu',
      mappedDrives: [{ letter: 'W', share: '\\\\wsl.localhost\\Ubuntu' }]
    })
  })

  it('checks the distro is running before reading the mapped drive through its share', async () => {
    await call(MAIN_WINDOW)
    expect(state.order.slice(0, 2)).toEqual(['running-check', 'drive-read'])
  })

  it('never reads the drive of a stopped distro', async () => {
    state.running = false
    expect(await call(MAIN_WINDOW)).toEqual({ outcome: 'distro-stopped', distro: 'Ubuntu' })
    expect(state.order).toEqual(['running-check'])
    expect(state.repair).not.toHaveBeenCalled()
  })

  it('refuses another window', async () => {
    expect(await call(8)).toEqual({ outcome: 'failed', detail: 'not-main-window' })
    expect(state.repair).not.toHaveBeenCalled()
  })

  it('refuses while a move of the distro runs', async () => {
    state.moving.add('Ubuntu')
    expect(await call(MAIN_WINDOW)).toEqual({ outcome: 'failed', detail: 'move-running' })
    expect(state.repair).not.toHaveBeenCalled()
  })

  it('refuses with WSL hosts off or blocked, before reading anything', async () => {
    state.optedIn = false
    expect(await call(MAIN_WINDOW)).toEqual({ outcome: 'failed', detail: 'unavailable' })
    state.optedIn = true
    state.acceptNewWork = false
    expect(await call(MAIN_WINDOW)).toEqual({ outcome: 'failed', detail: 'unavailable' })
    expect(state.repair).not.toHaveBeenCalled()
  })

  it('refuses a malformed request or an unknown repo', async () => {
    expect(await call(MAIN_WINDOW, { distro: 'Ubuntu' })).toEqual({
      outcome: 'failed',
      detail: 'invalid-request'
    })
    expect(await call(MAIN_WINDOW, { distro: 'Ubuntu', repoId: 'nope' })).toEqual({
      outcome: 'failed',
      detail: 'repo-missing'
    })
    expect(state.repair).not.toHaveBeenCalled()
  })
})
