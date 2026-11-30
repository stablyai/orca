import { describe, expect, it } from 'vitest'
import { findSshLinkedFolderProject } from './ssh-connect-link-folder-project'

describe('findSshLinkedFolderProject', () => {
  it('skips the prompt only for a folder already set up on that connected host’s server', () => {
    const repos = [
      { id: 'home', path: '/data/home', executionHostId: 'runtime:env-1' as const },
      { id: 'elsewhere', path: '/data/app', executionHostId: 'runtime:env-2' as const },
      { id: 'relay', path: '/data/relay', connectionId: 'target-1' }
    ]
    const served = { kind: 'managed' as const, environmentId: 'env-1' }
    const connected = { status: 'connected' as const, managedServer: served }

    expect(findSshLinkedFolderProject({ path: '/data/home', state: connected, repos })).toEqual({
      repo: { id: 'home', path: '/data/home', executionHostId: 'runtime:env-1' },
      environmentId: 'env-1'
    })
    expect(findSshLinkedFolderProject({ path: '/data/app', state: connected, repos })).toBeNull()
    expect(findSshLinkedFolderProject({ path: '/data/relay', state: connected, repos })).toBeNull()
    expect(findSshLinkedFolderProject({ path: '/data', state: connected, repos })).toBeNull()
    expect(
      findSshLinkedFolderProject({
        path: '/data/home',
        state: { status: 'connecting', managedServer: served },
        repos
      })
    ).toBeNull()
    expect(
      findSshLinkedFolderProject({
        path: '/data/home',
        state: { status: 'connected', managedServer: { kind: 'relay', reason: 'refused' } },
        repos
      })
    ).toBeNull()
    expect(findSshLinkedFolderProject({ path: '/data/home', state: undefined, repos })).toBeNull()
  })
})
