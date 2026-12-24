// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { RepositoryGitHubAccountSection } from './RepositoryGitHubAccountSection'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const repo: Repo = {
  id: 'repo-github-account',
  path: '/home/me/project',
  displayName: 'project',
  badgeColor: '#000',
  addedAt: 0,
  kind: 'git'
}

it('shows the gh account failure without the Electron IPC wrapper', async () => {
  vi.stubGlobal('api', {
    ...window.api,
    gh: {
      ...window.api?.gh,
      listBindableAccounts: vi
        .fn()
        .mockRejectedValue(
          new Error(
            "Error invoking remote method 'gh:listBindableAccounts': Error: WSL bridge is offline for this project"
          )
        )
    }
  })
  render(<RepositoryGitHubAccountSection repo={repo} updateRepo={() => true} forceVisible />)
  expect(await screen.findByText('WSL bridge is offline for this project')).toBeTruthy()
  expect(screen.queryByText(/Error invoking remote method/)).toBeNull()
})
