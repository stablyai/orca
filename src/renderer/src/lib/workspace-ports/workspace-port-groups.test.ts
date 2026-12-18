import { expect, it } from 'vitest'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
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
  const store = createTestStore()
  store.setState({
    activeWorktreeId: 'app::/app',
    worktreesByRepo: { app: [makeWorktree({ id: 'app::/app', repoId: 'app', hostId: 'local' })] },
    activeWorkspaceExecutionHostId: 'local',
    folderWorkspaces: [
      makeFolderWorkspace({
        id: 'remote',
        projectGroupId: 'team',
        executionHostId: 'runtime:dev%3Awest'
      })
    ]
  })
  const state = store.getState()
  expect(
    rows.map(({ runtimeTarget }) =>
      workspaceForExternalPort(state, getRuntimeTargetHostId(runtimeTarget))
    )
  ).toEqual(['app::/app', 'folder:remote'])
  expect(workspaceForExternalPort(state, 'runtime:other')).toBeNull()
})

it('treats a paired runtime’s local checkout as local only to that runtime', () => {
  const checkout = makeWorktree({
    id: 'app::/app',
    repoId: 'app',
    hostId: 'local',
    runtimeOwnerEnvironmentId: 'dev'
  })
  const store = createTestStore()
  store.setState({
    activeWorktreeId: checkout.id,
    activeWorkspaceExecutionHostId: 'local',
    worktreesByRepo: { app: [checkout] }
  })
  const state = store.getState()
  expect(workspaceForExternalPort(state, 'local')).toBeNull()
  expect(workspaceForExternalPort(state, 'runtime:dev')).toBe('app::/app')
})

it('falls back when local activation cannot distinguish twins until detection resolves them', () => {
  const local = makeWorktree({ id: 'app::/app', repoId: 'app', hostId: 'local' })
  const paired = { ...local, runtimeOwnerEnvironmentId: 'dev' }
  const fallback = { ...local, id: 'app::/other' }
  const store = createTestStore()
  store.setState({
    activeWorktreeId: local.id,
    activeWorkspaceExecutionHostId: 'local',
    worktreesByRepo: { app: [local, paired, fallback] }
  })
  expect(workspaceForExternalPort(store.getState(), 'local')).toBe('app::/other')
  store.setState({
    detectedWorktreesByRepo: {
      app: {
        repoId: 'app',
        authoritative: true,
        source: 'git',
        worktrees: [{ ...local, ownership: 'topo-managed', selectedCheckout: true, visible: true }]
      }
    }
  })
  expect(workspaceForExternalPort(store.getState(), 'local')).toBe('app::/app')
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
