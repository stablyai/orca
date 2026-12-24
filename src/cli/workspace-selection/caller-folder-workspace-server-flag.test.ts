import { afterEach, describe, expect, it, vi } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import { getFolderWorkspaceMissingRepoError } from './caller-folder-workspace'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

function emptyFolderClient(): RuntimeClient {
  const client = new RuntimeClient('/unused', undefined, null, null, 'orca')
  vi.spyOn(client, 'call').mockImplementation(async (method) => ({
    id: 'req-1',
    ok: true,
    _meta: { runtimeId: 'runtime-1' },
    result:
      method === 'folderWorkspace.list'
        ? {
            folderWorkspaces: [
              { id: 'folder-1', folderPath: '/srv/empty', projectGroupId: 'group-1' }
            ]
          }
        : method === 'projectGroup.list'
          ? { groups: [] }
          : { repos: [] }
  }))
  return client
}

async function messageFor(flags: Map<string, string | boolean>): Promise<string> {
  const error = await getFolderWorkspaceMissingRepoError(
    emptyFolderClient(),
    flags,
    'folder:folder-1'
  )
  if (!error) {
    throw new Error('Expected a missing-repo refusal')
  }
  return error.message
}

describe('folder workspace missing repo repo-add hint', () => {
  it('keeps the selected server on the repo add follow-up command', async () => {
    expect(await messageFor(new Map([['environment', 'build-box']]))).toContain(
      'orca repo add --path <repository path> --environment build-box, then pass --repo.'
    )
    expect(await messageFor(new Map([['environment', 'Local']]))).toContain(
      'orca repo add --path <repository path> --environment local, then pass --repo.'
    )
    expect(await messageFor(new Map())).toContain(
      'orca repo add --path <repository path>, then pass --repo.'
    )
  })
})
