import { vi } from 'vitest'
import type { RuntimeStore } from '../../../construction/runtime-store-contract'
import { partialRuntimeStore } from '../../../construction/test-context/runtime-store-partial-fixture'
import { announceSessionWrites } from '../../../terminal/layout/profile-session-store.test-fixture'

export const MAILBOX_REPO = {
  id: 'repo-mailbox',
  path: '/tmp/mailbox',
  displayName: 'mailbox',
  badgeColor: 'blue',
  addedAt: 1
}

/** Keep main-owned pane bindings in the fixture's session layout. */
export function mailboxLayoutStore(): RuntimeStore {
  const store = partialRuntimeStore({
    getProjects: () => [],
    getRepos: () => [MAILBOX_REPO],
    getRepo: (id) => (id === MAILBOX_REPO.id ? MAILBOX_REPO : undefined),
    addRepo: vi.fn<RuntimeStore['addRepo']>(),
    updateRepo: vi.fn<RuntimeStore['updateRepo']>(),
    getAllWorktreeMeta: () => ({}),
    getWorktreeMeta: () => undefined,
    setWorktreeMeta: vi.fn<RuntimeStore['setWorktreeMeta']>(),
    setWorktreeMetaBatch: vi.fn<RuntimeStore['setWorktreeMetaBatch']>(),
    removeWorktreeMeta: vi.fn<RuntimeStore['removeWorktreeMeta']>(),
    getGitHubCache: vi.fn<RuntimeStore['getGitHubCache']>(),
    getSettings: () => ({
      workspaceDir: '/workspaces',
      nestWorkspaces: false,
      refreshLocalBaseRefOnWorktreeCreate: false,
      branchPrefix: 'none',
      branchPrefixCustom: ''
    })
  })
  // Session writes notify main, as the profile store does, so saved sleep records reach it.
  announceSessionWrites(store)
  return store
}
