// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'

const host = vi.hoisted(() => ({ isUnread: true, failingLoads: 3 }))

vi.mock('./folder-workspace-creation', () => ({
  createFolderWorkspaceCreateAction: () => {
    if (host.failingLoads > 0) {
      host.failingLoads -= 1
      throw new Error('chunk load failed')
    }
    return async () => null
  }
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (
    _target: unknown,
    method: string,
    params: { updates: Partial<FolderWorkspace> }
  ) => {
    if (method === 'folderWorkspace.update') {
      host.isUnread = params.updates.isUnread!
      return { folderWorkspace: makeFolderWorkspace({ id: 'folder', isUnread: host.isUnread }) }
    }
    return { folderWorkspaces: [makeFolderWorkspace({ id: 'folder', isUnread: host.isUnread })] }
  }
}))

import { useAppStore } from '@/store'
import { clearWorkspaceUnreadFlag } from '../slices/workspace-attention/workspace-unread-flag'
import { makeFolderWorkspace } from './folder-workspace.test-fixture'

it('shows the saved read state after a failed load, so marking it read again saves it', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  useAppStore.setState({
    projectGroups: [],
    folderWorkspaces: [
      makeFolderWorkspace({ id: 'folder', isUnread: true, executionHostId: 'runtime:server' })
    ]
  })
  const shown = () => useAppStore.getState().folderWorkspaces[0]?.isUnread
  const markRead = () =>
    clearWorkspaceUnreadFlag(useAppStore.setState, useAppStore.getState, 'folder:folder')

  markRead()
  expect(shown()).toBe(false)
  await vi.waitFor(() => expect(shown()).toBe(true), { timeout: 5_000 })
  expect(host.isUnread).toBe(true)

  markRead()
  await vi.waitFor(() => expect(host.isUnread).toBe(false))
  expect(shown()).toBe(false)
})
