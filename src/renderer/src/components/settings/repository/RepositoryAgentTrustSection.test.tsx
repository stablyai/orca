// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { RepositoryAgentTrustSection } from './RepositoryAgentTrustSection'

afterEach(cleanup)

const repo: Repo = {
  id: 'repo-1',
  path: '/repos/acme-web',
  displayName: 'acme-web',
  badgeColor: '#3b82f6',
  addedAt: 0,
  agentWorkspaceTrust: 'pre-trust'
}

it('reports when a folder trust choice did not persist', async () => {
  render(<RepositoryAgentTrustSection repo={repo} updateRepo={async () => true} />)
  fireEvent.click(screen.getByRole('radio', { name: 'Let agents ask' }))
  await Promise.resolve()
  expect(screen.queryByRole('alert')).toBeNull()

  cleanup()
  render(<RepositoryAgentTrustSection repo={repo} updateRepo={async () => false} />)
  fireEvent.click(screen.getByRole('radio', { name: 'Let agents ask' }))
  expect(await screen.findByRole('alert')).toHaveProperty(
    'textContent',
    'Could not save. Try again.'
  )
})
