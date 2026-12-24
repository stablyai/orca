// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WslMoveOrchestratorRecord } from '../../../../shared/wsl-move/wsl-move-orchestrator-types'

const mocks = vi.hoisted(() => ({ toast: vi.fn(), success: vi.fn() }))
vi.mock('sonner', () => ({ toast: Object.assign(mocks.toast, { success: mocks.success }) }))
type RepoRow = { id: string; displayName: string; executionHostId?: string }
const catalogs = vi.hoisted(() => ({
  repos: new Array<RepoRow>(),
  fetchReposForAllHosts: vi.fn(async () => {}),
  fetchFolderWorkspacesForAllHosts: vi.fn(async () => {}),
  fetchProjectGroupsForAllHosts: vi.fn(async () => {}),
  fetchWslMovedProjects: vi.fn(async () => {})
}))
type AppListener = (state: typeof catalogs, previous: typeof catalogs) => void
const appListeners = vi.hoisted(() => new Set<AppListener>())
vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => catalogs,
    subscribe: (listener: AppListener) => {
      appListeners.add(listener)
      return () => appListeners.delete(listener)
    }
  }
}))

import {
  followWslMoveOrchestratorStatus,
  useWslMoveOrchestratorStatus,
  wslMoveOrchestratorRecordFor
} from './wsl-move-orchestrator-status'
import { wslMoveOrchestratorLine } from './wsl-move-orchestrator-copy'

const PARKED: WslMoveOrchestratorRecord = {
  distro: 'Ubuntu',
  state: { kind: 'parked', reason: 'stuck' },
  attempts: 0,
  appVersion: '1.0.0',
  updatedAt: 1
}

describe('followWslMoveOrchestratorStatus', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  // Main answers null until its orchestrator exists; its first publish then carries the sidecar.
  it('shows a persisted parked record from the first publish without a toast', async () => {
    let push: (list: WslMoveOrchestratorRecord[]) => void = () => {}
    vi.stubGlobal('api', {
      wslMove: {
        listOrchestrator: async () => null,
        onOrchestratorStatus: (listener: (list: WslMoveOrchestratorRecord[]) => void) => {
          push = listener
          return () => {}
        }
      }
    })
    const stop = followWslMoveOrchestratorStatus()
    await Promise.resolve()
    await Promise.resolve()

    push([PARKED])

    const record = wslMoveOrchestratorRecordFor(
      useWslMoveOrchestratorStatus.getState().records,
      'Ubuntu'
    )
    expect(wslMoveOrchestratorLine(record)?.kind).toBe('stuck')
    expect(mocks.toast).not.toHaveBeenCalled()
    expect(mocks.success).not.toHaveBeenCalled()
    stop()
  })

  // A Move to host can re-pair the same host id without a reload or a host-list change.
  it("refetches the hosts' projects when a Move to host ends, and not otherwise", async () => {
    let push: (list: WslMoveOrchestratorRecord[]) => void = () => {}
    vi.stubGlobal('api', {
      wslMove: {
        listOrchestrator: async () => null,
        onOrchestratorStatus: (listener: (list: WslMoveOrchestratorRecord[]) => void) => {
          push = listener
          return () => {}
        }
      }
    })
    const stop = followWslMoveOrchestratorStatus()
    const at = (state: WslMoveOrchestratorRecord['state']) => [{ ...PARKED, state }]
    push(at({ kind: 'distro-replaced' }))
    push(at({ kind: 'distro-replaced', unreachable: true }))
    expect(catalogs.fetchReposForAllHosts).not.toHaveBeenCalled()
    push(at({ kind: 'done', migrationId: 'm0' }))
    expect(catalogs.fetchReposForAllHosts).toHaveBeenCalledTimes(1)
    expect(catalogs.fetchFolderWorkspacesForAllHosts).toHaveBeenCalledTimes(1)
    expect(catalogs.fetchWslMovedProjects).toHaveBeenCalledTimes(1)
    stop()
  })

  // The click leaves the offer before the connect re-pairs; a release failing after it comes back.
  it('refetches again when a Move to host fails back to the offer after connecting', async () => {
    let push: (list: WslMoveOrchestratorRecord[]) => void = () => {}
    vi.stubGlobal('api', {
      wslMove: {
        listOrchestrator: async () => null,
        onOrchestratorStatus: (listener: (list: WslMoveOrchestratorRecord[]) => void) => {
          push = listener
          return () => {}
        }
      }
    })
    catalogs.fetchReposForAllHosts.mockClear()
    const stop = followWslMoveOrchestratorStatus()
    const at = (state: WslMoveOrchestratorRecord['state']) => [{ ...PARKED, state }]
    push(at({ kind: 'distro-replaced' }))
    push(at({ kind: 'pending' }))
    expect(catalogs.fetchReposForAllHosts).toHaveBeenCalledTimes(1)
    push(at({ kind: 'distro-replaced', failed: 'folders-unreadable' }))
    expect(catalogs.fetchReposForAllHosts).toHaveBeenCalledTimes(2)
    stop()
  })

  it('names the skipped projects once the repo lists load after the notice', async () => {
    let push: (list: WslMoveOrchestratorRecord[]) => void = () => {}
    vi.stubGlobal('api', {
      wslMove: {
        listOrchestrator: async () => null,
        onOrchestratorStatus: (listener: (list: WslMoveOrchestratorRecord[]) => void) => {
          push = listener
          return () => {}
        }
      }
    })
    mocks.toast.mockReset()
    catalogs.repos = []
    const stop = followWslMoveOrchestratorStatus()
    push([
      {
        distro: 'Ubuntu',
        state: { kind: 'done', migrationId: 'm1' },
        attempts: 0,
        appVersion: '1.0.0',
        updatedAt: 1,
        notice: {
          kind: 'moved',
          migrationId: 'm1',
          skipped: [{ id: 'app', reason: 'host-path-conflict' }]
        }
      }
    ])
    const description = (): string => mocks.toast.mock.calls.at(-1)?.[1].description
    expect(description()).not.toContain('app')
    const previous = { ...catalogs }
    catalogs.repos = [{ id: 'app', displayName: 'my-app' }]
    for (const listener of appListeners) {
      listener(catalogs, previous)
    }
    expect(description()).toContain('on the WSL host: my-app.')
    // Every name known: later list changes redraw nothing.
    const drawn = mocks.toast.mock.calls.length
    for (const listener of appListeners) {
      listener({ ...catalogs, repos: [...catalogs.repos] }, catalogs)
    }
    expect(mocks.toast).toHaveBeenCalledTimes(drawn)
    stop()
  })

  it('stops asking for a name the loaded repo lists no longer have', async () => {
    let push: (list: WslMoveOrchestratorRecord[]) => void = () => {}
    vi.stubGlobal('api', {
      wslMove: {
        listOrchestrator: async () => null,
        onOrchestratorStatus: (listener: (list: WslMoveOrchestratorRecord[]) => void) => {
          push = listener
          return () => {}
        }
      }
    })
    mocks.toast.mockReset()
    catalogs.repos = []
    const stop = followWslMoveOrchestratorStatus()
    push([
      {
        distro: 'Ubuntu',
        state: { kind: 'done', migrationId: 'm1' },
        attempts: 0,
        appVersion: '1.0.0',
        updatedAt: 1,
        notice: {
          kind: 'moved',
          migrationId: 'm1',
          skipped: [{ id: 'removed', reason: 'host-path-conflict' }]
        }
      }
    ])
    // The lists load without the repo (removed since): nothing to redraw, however they change.
    const change = (repos: typeof catalogs.repos): void => {
      const previous = { ...catalogs }
      catalogs.repos = repos
      for (const listener of appListeners) {
        listener(catalogs, previous)
      }
    }
    const drawn = mocks.toast.mock.calls.length
    change([{ id: 'other', displayName: 'other' }])
    change([
      { id: 'other', displayName: 'other' },
      { id: 'more', displayName: 'more' }
    ])
    expect(mocks.toast).toHaveBeenCalledTimes(drawn)
    stop()
  })

  it('names a local repo whose list loads after the host’s rows', async () => {
    let push: (list: WslMoveOrchestratorRecord[]) => void = () => {}
    vi.stubGlobal('api', {
      wslMove: {
        listOrchestrator: async () => null,
        onOrchestratorStatus: (listener: (list: WslMoveOrchestratorRecord[]) => void) => {
          push = listener
          return () => {}
        }
      }
    })
    mocks.toast.mockReset()
    catalogs.repos = []
    const stop = followWslMoveOrchestratorStatus()
    push([
      {
        distro: 'Ubuntu',
        state: { kind: 'done', migrationId: 'm1' },
        attempts: 0,
        appVersion: '1.0.0',
        updatedAt: 1,
        notice: {
          kind: 'moved',
          migrationId: 'm1',
          skipped: [{ id: 'app', reason: 'host-path-conflict' }]
        }
      }
    ])
    const change = (repos: typeof catalogs.repos): void => {
      const previous = { ...catalogs }
      catalogs.repos = repos
      for (const listener of appListeners) {
        listener(catalogs, previous)
      }
    }
    // Startup seeds the host's saved rows first, then the local list.
    const hostRow = { id: 'app', displayName: 'host-row', executionHostId: 'runtime:wsl' }
    change([hostRow])
    change([hostRow, { id: 'app', displayName: 'my-app' }])
    expect(mocks.toast.mock.calls.at(-1)?.[1].description).toContain('on the WSL host: my-app.')
    stop()
    expect(appListeners.size).toBe(0)
  })
})
