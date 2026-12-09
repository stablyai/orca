// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { ok } from 'node:assert/strict'
import { afterEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { i18n } from '@/i18n/i18n'
import { OrcaYamlApprovalRow } from './OrcaYamlApprovalRow'
import { getRepositoryGitHooksSearchMetadata } from './repository-git-hooks-search-entries'

const repo: Repo = {
  id: 'sample-repo',
  path: '/sample',
  displayName: 'Sample',
  badgeColor: '#000',
  addedAt: 0
}
const state = {
  repos: [repo],
  projectGroups: [],
  trustedOrcaHooks: {},
  settingsSearchQuery: ''
}

vi.mock('@/store/index', () => ({
  useAppStore: (select: (data: typeof state) => unknown) => select(state)
}))
vi.mock('@/store/retained-views/app-state-view', () => ({
  useAppStateValue: (select: (data: typeof state) => unknown) => select(state)
}))

afterEach(async () => {
  cleanup()
  await i18n.changeLanguage('en')
})

it('shows approval for a localized search alias and hides it for unrelated queries', async () => {
  i18n.addResource(
    'fr',
    'translation',
    'components.settings.RepositoryHooksSection.keywordRevoke',
    'révoquer'
  )
  await i18n.changeLanguage('fr')

  const { approval } = getRepositoryGitHooksSearchMetadata(repo)
  ok(approval)
  const row = () => (
    <OrcaYamlApprovalRow searchEntry={approval} repoId={repo.id} hostId="local" hasSharedSetup />
  )
  state.settingsSearchQuery = 'révoquer'
  const { rerender } = render(row())
  expect(screen.getByRole('heading', { name: 'orca.yaml scripts' })).toBeTruthy()

  state.settingsSearchQuery = 'terminal font'
  rerender(row())
  expect(screen.queryByRole('heading', { name: 'orca.yaml scripts' })).toBeNull()
})
