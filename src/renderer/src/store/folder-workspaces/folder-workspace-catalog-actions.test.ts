// @vitest-environment happy-dom

import { beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { makeFolderWorkspace } from './folder-workspace.test-fixture'

const { callRuntimeRpcMock } = vi.hoisted(() => ({ callRuntimeRpcMock: vi.fn() }))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => callRuntimeRpcMock(...args)
}))

const SERVER = { runtimeEnvironmentId: 'env-remote' }

beforeEach(() => {
  callRuntimeRpcMock.mockReset()
  useAppStore.setState({
    projectGroups: [],
    folderWorkspaces: [],
    folderWorkspaceCatalogByHost: {},
    removedRuntimeEnvironmentIds: new Set()
  })
})

it('settles a read that a newer read fenced out only once the newer rows are in the store', async () => {
  type Answer = { folderWorkspaces: FolderWorkspace[] }
  const answers: ((rows: Answer) => void)[] = []
  callRuntimeRpcMock.mockImplementation(
    () => new Promise<Answer>((resolve) => answers.push(resolve))
  )
  const home = makeFolderWorkspace({ id: 'bot-home' })
  const store = useAppStore.getState()

  let settled = false
  const opening = store.fetchFolderWorkspaces(SERVER).then(() => {
    settled = true
  })
  // The server's own change notice re-reads the same list while the first read is out.
  const refreshing = store.fetchFolderWorkspaces(SERVER)
  answers[0]({ folderWorkspaces: [home] })
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(settled).toBe(false)

  answers[1]({ folderWorkspaces: [home] })
  await Promise.all([opening, refreshing])
  expect(useAppStore.getState().folderWorkspaces.map((workspace) => workspace.id)).toEqual([
    'bot-home'
  ])
})
