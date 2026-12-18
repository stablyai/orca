import { expect, it } from 'vitest'

import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { aiVaultSessionOwnerWorkspaces } from './ai-vault-session-worktree'

it('inherits the folder host from its project group, matching resume validation', () => {
  const folder = makeFolderWorkspace({ id: 'folder-a', folderPath: '/remote/a' })
  const [converted] = aiVaultSessionOwnerWorkspaces(
    [],
    [folder],
    [{ id: 'group-1', executionHostId: 'ssh:remote-box' }]
  )
  expect(converted.hostId).toBe('ssh:remote-box')
})

it('derives the folder host from the project group connection', () => {
  const folder = makeFolderWorkspace({ id: 'folder-a', folderPath: '/remote/a' })
  const [converted] = aiVaultSessionOwnerWorkspaces(
    [],
    [folder],
    [{ id: 'group-1', connectionId: 'remote box' }]
  )
  expect(converted.hostId).toBe('ssh:remote%20box')
})

it('prefers the group host stamp over the row connection, like resume validation does', () => {
  const folder = makeFolderWorkspace({
    id: 'folder-a',
    folderPath: '/remote/a',
    connectionId: 'row-box'
  })
  const [converted] = aiVaultSessionOwnerWorkspaces(
    [],
    [folder],
    [{ id: 'group-1', executionHostId: 'ssh:remote-box' }]
  )
  expect(converted.hostId).toBe('ssh:remote-box')
})

it('keeps the row-only conversion when neither row nor group carries host information', () => {
  const folder = makeFolderWorkspace({ id: 'folder-a', folderPath: '/work/a' })
  const [converted] = aiVaultSessionOwnerWorkspaces([], [folder], [{ id: 'group-1' }])
  expect(converted.hostId).toBe('local')
})
