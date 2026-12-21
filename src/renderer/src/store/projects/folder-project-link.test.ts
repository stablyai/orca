import { afterEach, expect, it, vi } from 'vitest'
import type { FolderWorkspacePathStatus } from '../../../../shared/folder-workspaces/folder-workspace-path-status'
import { TEST_REPO } from '../repos/repo.test-fixture'
import { createTestStore } from '../testing/app-store-test-fixture'
import { pinFolderProjectSource } from './folder-project-link'

const readStatus = vi.hoisted(() =>
  vi.fn<(...args: unknown[]) => Promise<FolderWorkspacePathStatus>>()
)
vi.mock('../folder-workspaces/folder-workspace-path-status-read', () => ({
  readFolderWorkspacePathStatus: readStatus
}))

const path = '/srv/docs'
const source = {
  ...TEST_REPO,
  id: 'docs',
  path: '/home/docs',
  kind: 'folder' as const,
  executionHostId: 'local' as const
}

function linkToServer() {
  const pin = vi.fn().mockResolvedValue({
    repo: { ...source, linkedFolderProjectId: 'repo:docs' }
  })
  const store = createTestStore()
  store.setState({ repos: [source], updateProjectHostSetup: pin })
  const linked = pinFolderProjectSource(store.getState(), {
    projectId: 'repo:docs',
    hostId: 'runtime:server',
    kind: 'folder',
    path
  })
  return { pin, linked }
}

afterEach(() => readStatus.mockReset())

it.each([
  ['missing', 'Folder does not exist: /srv/docs'],
  ['not-directory', 'Path is not a folder: /srv/docs']
] as const)('leaves the source unpinned when the destination is %s', async (reason, message) => {
  readStatus.mockResolvedValue({ path, exists: false, reason })
  const { pin, linked } = linkToServer()
  await expect(linked).rejects.toThrow(message)
  expect(readStatus).toHaveBeenCalledWith({ scope: 'path', path }, 'server')
  expect(pin).not.toHaveBeenCalled()
})

// A stopped WSL distro reports "unavailable"; the setup that follows can start it.
it('pins the source when the destination cannot be checked', async () => {
  readStatus.mockResolvedValue({ path, exists: false, reason: 'unavailable' })
  const { pin, linked } = linkToServer()
  await linked
  expect(pin).toHaveBeenCalledWith({
    setupId: 'docs',
    hostId: 'local',
    updates: { path: '/home/docs', pinFolderProjectId: 'repo:docs' }
  })
})
