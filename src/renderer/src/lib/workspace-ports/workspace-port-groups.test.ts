import { expect, it } from 'vitest'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import type { WorkspacePortScanResult } from '../../../../shared/workspace/ports/workspace-ports'
import {
  getExternalWorkspacePorts,
  getWorkspacePortGroups,
  workspacePortTargetForWorktree
} from './workspace-port-groups'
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

it('treats a paired runtime’s local checkout as local only to that runtime', () => {
  const checkout = {
    id: 'app::/app',
    repoId: 'app',
    hostId: 'local',
    runtimeOwnerEnvironmentId: 'dev'
  } as const
  const state = {
    activeWorktreeId: checkout.id,
    activeWorkspaceExecutionHostId: 'local',
    worktreesByRepo: { app: [checkout] }
  } as const
  expect(workspaceForExternalPort(state, 'local')).toBeNull()
  expect(workspaceForExternalPort(state, 'runtime:dev')).toBe('app::/app')
})

it('keeps identical workspace listeners on separate scan targets even with the same owner and PID', () => {
  const scan: WorkspacePortScanResult = {
    platform: 'linux',
    scannedAt: 1,
    ports: [
      {
        kind: 'workspace',
        id: 'tcp:3000',
        pid: 42,
        port: 3000,
        bindHost: '0.0.0.0',
        connectHost: 'localhost',
        protocol: 'http',
        owner: {
          worktreeId: 'app::/app',
          repoId: 'app',
          displayName: 'App',
          path: '/app',
          confidence: 'cwd'
        }
      }
    ]
  }
  const groups = getWorkspacePortGroups({
    'local:all': scan,
    'environment:dev:west:all': scan,
    'all-hosts:all': scan
  })
  expect(groups.map((group) => [group.runtimeTarget, group.ports.length])).toEqual([
    [{ kind: 'local' }, 1],
    [{ kind: 'environment', environmentId: 'dev:west' }, 1]
  ])
  expect(groups[0].key).not.toBe(groups[1].key)
  expect(
    workspacePortTargetForWorktree(
      { hostId: 'local', runtimeOwnerEnvironmentId: 'dev:west' },
      undefined
    )
  ).toEqual(groups[1].runtimeTarget)
})
