import { afterEach, expect, it, vi } from 'vitest'
import { setProjectsHiddenHosts } from '../../../../shared/project/catalog/hidden-projects'
import type { WorkspacePortScanResult } from '../../../../shared/workspace/ports/workspace-ports'
import { runWorkspacePortScanForTarget } from './workspace-port-scan-client'
import {
  refreshWorkspacePortScanForTarget,
  type WorkspacePortScanPublisher
} from './workspace-port-scan-refresh'
import { setWorkspacePortScanTargets, startWorkspacePortScan } from './workspace-port-scan-requests'

vi.mock('./workspace-port-scan-client', () => ({ runWorkspacePortScanForTarget: vi.fn() }))

const local = { kind: 'local' } as const
const remote = { kind: 'environment', environmentId: 'dev' } as const
const latest: WorkspacePortScanResult = { platform: 'linux', scannedAt: 2, ports: [] }

function createPublisher(): WorkspacePortScanPublisher {
  let scans: Record<string, WorkspacePortScanResult> = {}
  return {
    getWorkspacePortScansByKey: () => scans,
    replaceWorkspacePortScans: (next) => {
      scans = next
    }
  }
}

afterEach(() => {
  setWorkspacePortScanTargets([])
  setProjectsHiddenHosts(new Set())
  vi.resetAllMocks()
})

it('rejects both stale successes and failures without invalidating another host', async () => {
  setWorkspacePortScanTargets([local, remote])
  const visible = Promise.withResolvers<WorkspacePortScanResult>()
  const opening = Promise.withResolvers<WorkspacePortScanResult>()
  const other = Promise.withResolvers<WorkspacePortScanResult>()
  vi.mocked(runWorkspacePortScanForTarget)
    .mockReturnValueOnce(visible.promise)
    .mockReturnValueOnce(other.promise)
    .mockReturnValueOnce(opening.promise)
    .mockResolvedValueOnce(latest)
  const publisher = createPublisher()
  const args = { ...publisher, runtimeTarget: remote }
  const pending = [
    refreshWorkspacePortScanForTarget({ ...args, mode: 'visible' }),
    refreshWorkspacePortScanForTarget({ ...publisher, runtimeTarget: local }),
    refreshWorkspacePortScanForTarget(args)
  ]
  await refreshWorkspacePortScanForTarget({ ...args, fresh: true })
  visible.resolve({ platform: 'linux', scannedAt: 1, ports: [] })
  opening.reject(new Error('old error'))
  other.resolve({ platform: 'darwin', scannedAt: 1, ports: [] })
  await Promise.all(pending)
  expect(publisher.getWorkspacePortScansByKey()).toEqual({
    'environment:dev:all': { platform: 'linux', scannedAt: 2, ports: [] },
    'local:all': { platform: 'darwin', scannedAt: 1, ports: [] }
  })
})

it('does not restore a departed host even if its key returns before the response', async () => {
  setWorkspacePortScanTargets([remote])
  const delayed = Promise.withResolvers<WorkspacePortScanResult>()
  vi.mocked(runWorkspacePortScanForTarget).mockReturnValueOnce(delayed.promise)
  const publisher = createPublisher()
  const pending = refreshWorkspacePortScanForTarget({ ...publisher, runtimeTarget: remote })
  setWorkspacePortScanTargets([])
  setWorkspacePortScanTargets([remote])
  delayed.resolve(latest)
  await pending
  expect(publisher.getWorkspacePortScansByKey()).toEqual({})
})

it('excludes a newly shared host from publication and manual refresh', async () => {
  setWorkspacePortScanTargets([remote])
  vi.mocked(runWorkspacePortScanForTarget).mockResolvedValue(latest)
  const publisher = createPublisher()
  const pending = refreshWorkspacePortScanForTarget({ ...publisher, runtimeTarget: remote })
  setProjectsHiddenHosts(new Set(['runtime:dev']))
  expect(startWorkspacePortScan(remote, { fresh: true })).toBeNull()
  await pending
  expect(publisher.getWorkspacePortScansByKey()).toEqual({})
})
