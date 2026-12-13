// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WslMoveOrchestratorRecord } from '../../../../shared/wsl-move/wsl-move-orchestrator-types'

const mocks = vi.hoisted(() => ({ toast: vi.fn(), success: vi.fn() }))
vi.mock('sonner', () => ({ toast: Object.assign(mocks.toast, { success: mocks.success }) }))
const catalogs = vi.hoisted(() => ({
  fetchReposForAllHosts: vi.fn(async () => {}),
  fetchFolderWorkspacesForAllHosts: vi.fn(async () => {}),
  fetchProjectGroupsForAllHosts: vi.fn(async () => {}),
  fetchWslMovedProjects: vi.fn(async () => {})
}))
vi.mock('@/store', () => ({ useAppStore: { getState: () => catalogs } }))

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
})
