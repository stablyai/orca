import { expect, it } from 'vitest'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import type { WorkspacePortScanResult } from '../../../../shared/workspace/ports/workspace-ports'
import { getExternalWorkspacePorts } from './workspace-port-groups'
import { workspaceForExternalPort } from './workspace-port-hosts'

it('keeps duplicate external listeners on their own hosts and selects a matching browser workspace', () => {
  const scan: WorkspacePortScanResult = {
    platform: 'linux',
    scannedAt: 1,
    ports: [
      {
        kind: 'external',
        id: 'tcp:3000',
        bindHost: '0.0.0.0',
        connectHost: 'localhost',
        port: 3000,
        protocol: 'http'
      }
    ]
  }
  const rows = getExternalWorkspacePorts({
    'local:all': scan,
    'environment:dev:west:all': scan,
    'all-hosts:all': scan
  })
  const state = {
    activeWorktreeId: 'app::/app',
    activeWorkspaceExecutionHostId: 'local',
    folderWorkspaces: [
      { id: 'remote', projectGroupId: 'team', executionHostId: 'runtime:dev:west' }
    ]
  } as const
  expect(
    rows.map(({ runtimeTarget }) =>
      workspaceForExternalPort(state, getRuntimeTargetHostId(runtimeTarget))
    )
  ).toEqual(['app::/app', 'folder:remote'])
  expect(workspaceForExternalPort(state, 'runtime:other')).toBeNull()
})
