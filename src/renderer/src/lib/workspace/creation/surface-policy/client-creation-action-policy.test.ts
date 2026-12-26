import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import type { RuntimeHostStatusSnapshot } from '../../../../../../shared/remote-runtime/host-status/runtime-host-status'
import {
  getWorkspaceClientCreationActionPolicy,
  refreshUnknownPairedBrowserStatus
} from './client-creation-action-policy'

const environmentId = 'recruitment-server'
const worktreeId = 'folder:recruitment'
const reply = createCompatibleRuntimeStatusResponse()
const failedSnapshot: RuntimeHostStatusSnapshot = {
  environmentId,
  pairingRevision: 3,
  sequence: 1,
  checkedAt: 1,
  status: null,
  verification: 'unavailable',
  transport: 'unknown'
}

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState({
    folderWorkspaces: [
      makeFolderWorkspace({ id: 'recruitment', executionHostId: 'runtime:recruitment-server' })
    ]
  })
  useAppStore
    .getState()
    .setRuntimeEnvironments([publicRuntimeEnvironment({ id: environmentId, pairingRevision: 3 })])
  useAppStore.getState().applyRuntimeHostStatusSnapshot(failedSnapshot)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('allows paired placement after a failed status probe when the host answers again', async () => {
  vi.stubGlobal('window', {
    api: {
      runtimeEnvironments: {
        getStatus: async () => reply,
        getStatusSnapshots: async () => [
          {
            ...failedSnapshot,
            sequence: 2,
            verification: 'verified',
            transport: 'ready',
            status: reply.result
          }
        ]
      }
    }
  })

  await expect(
    refreshUnknownPairedBrowserStatus(useAppStore.getState, worktreeId)
  ).resolves.toBeUndefined()
  expect(getWorkspaceClientCreationActionPolicy(useAppStore.getState(), worktreeId)).toMatchObject({
    'managed-browser': { state: 'enabled', provider: 'paired-runtime' }
  })
})

it('rejects browser creation when the status snapshot remains pending', async () => {
  useAppStore.getState().clearRuntimeEnvironmentStatus(environmentId)
  vi.useFakeTimers()
  vi.stubGlobal('window', {
    api: {
      runtimeEnvironments: {
        getStatus: async () => reply,
        getStatusSnapshots: () => new Promise<never>(() => {})
      }
    }
  })

  const result = refreshUnknownPairedBrowserStatus(useAppStore.getState, worktreeId)
  const rejected = expect(result).rejects.toThrow()
  await vi.runAllTimersAsync()
  await rejected
})
