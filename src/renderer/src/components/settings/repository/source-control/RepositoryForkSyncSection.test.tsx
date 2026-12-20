// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { RepositoryForkSyncSection } from './RepositoryForkSyncSection'

afterEach(cleanup)

function makeRepo(overrides: Partial<Repo> = {}): Repo {
  return {
    id: 'sample',
    path: '/repos/sample',
    displayName: 'sample',
    badgeColor: '#6366f1',
    addedAt: 0,
    kind: 'git',
    upstream: { owner: 'example-org', repo: 'sample' },
    ...overrides
  }
}

describe('RepositoryForkSyncSection', () => {
  it('hides the fork sync panel when the repo only has stale self-upstream metadata', () => {
    const selfUpstreamRepo = makeRepo({
      gitRemoteIdentity: {
        remoteName: 'origin',
        canonicalKey: 'github.com/example-org/sample',
        remoteUrl: 'https://github.com/example-org/sample.git'
      }
    })

    const { container } = render(
      <RepositoryForkSyncSection repo={selfUpstreamRepo} updateRepo={vi.fn()} forceVisible />
    )

    expect(container.firstChild).toBeNull()
    expect(screen.queryByText('Keep fork up to date')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Sync now' })).toBeNull()
    expect(screen.queryByText('Fork of example-org/sample')).toBeNull()
  })

  it('renders the fork sync panel and caption for valid non-self forks', () => {
    const distinctOriginFork = makeRepo({
      gitRemoteIdentity: {
        remoteName: 'origin',
        canonicalKey: 'github.com/alice/sample',
        remoteUrl: 'https://github.com/alice/sample.git'
      }
    })

    const distinctView = render(
      <RepositoryForkSyncSection repo={distinctOriginFork} updateRepo={vi.fn()} forceVisible />
    )
    expect(screen.getByText('Keep fork up to date')).toBeTruthy()
    expect(screen.getByText('Fork of example-org/sample')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Sync now' })).toBeTruthy()
    distinctView.unmount()

    const upstreamRemoteFork = makeRepo({
      gitRemoteIdentity: {
        remoteName: 'upstream',
        canonicalKey: 'github.com/example-org/sample',
        remoteUrl: 'https://github.com/example-org/sample.git'
      }
    })

    render(
      <RepositoryForkSyncSection repo={upstreamRemoteFork} updateRepo={vi.fn()} forceVisible />
    )
    expect(screen.getByText('Keep fork up to date')).toBeTruthy()
    expect(screen.getByText('Fork of example-org/sample')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Sync now' })).toBeTruthy()
  })
})
