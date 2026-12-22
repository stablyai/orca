// A handed-over project's retired names must land under the key the receiver computes, not only the
// one this client's per-host Workspace Directory gives.
import { expect, it } from 'vitest'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { getDefaultPersistedState } from '../../../../shared/orca-profiles/constants'
import type { Repo } from '../../../../shared/repository/repo-types'
import { extractRetiredNameRegistriesByNamespace } from '../../../orca-profiles/project-transfer/profile-project-retired-name-transfer'
import { collectOrcadMigrationRetiredWorktreeNamespaces } from '../../../persistence/migrating-orcad-catalog/source/worktrees/orcad-source-retired-worktree-names'
import { getRemoteRetirementNamespaceKey } from './worktree-name-retirement'

const hostId: ExecutionHostId = 'ssh:mini'
const repo: Repo = {
  id: 'repo-1',
  path: '/home/me/milvus',
  connectionId: 'mini',
  executionHostId: hostId,
  displayName: 'milvus',
  badgeColor: '#000',
  addedAt: 1,
  kind: 'git'
}

function sourceWithHostDirectory() {
  const state = getDefaultPersistedState('/Users/me')
  const plain = state.settings
  const siblingKey = getRemoteRetirementNamespaceKey(repo, plain)
  state.settings = {
    ...plain,
    hostSettingOverrides: { [hostId]: { defaultWorktreeLocation: '/srv/workspaces' } }
  }
  const hostKey = getRemoteRetirementNamespaceKey(repo, state.settings)
  if (!siblingKey || !hostKey) {
    throw new Error('expected remote namespaces')
  }
  expect(hostKey).not.toBe(siblingKey)
  state.retiredWorktreeNamesByNamespace = {
    [siblingKey]: { exhaustedTiers: 0, names: ['nautilus'] },
    [hostKey]: { exhaustedTiers: 0, names: ['urchin'] }
  }
  return { state, plain, siblingKey, hostKey }
}

it('files both histories under every key the target profile may read', () => {
  const { state, plain, siblingKey, hostKey } = sourceWithHostDirectory()

  // A target without the directory reads the sibling key; one with it reads the directory's key, and
  // the sibling key again once the directory is cleared.
  for (const targetSettings of [plain, state.settings]) {
    const transferred = extractRetiredNameRegistriesByNamespace(state, repo, targetSettings)
    expect(Object.keys(transferred).sort()).toEqual([siblingKey, hostKey].sort())
    for (const registry of Object.values(transferred)) {
      expect(registry.names).toEqual(expect.arrayContaining(['nautilus', 'urchin']))
    }
  }
})

it('exports an orcad migration without the client-only host directory in the key', () => {
  const { state, siblingKey, hostKey } = sourceWithHostDirectory()

  const [entry, ...rest] = collectOrcadMigrationRetiredWorktreeNamespaces(state, {
    repositories: [repo]
  })
  expect(rest).toEqual([])
  expect(entry?.namespaceKey).toBe(siblingKey.replace(/^ssh:\?/, 'local'))
  expect(entry?.sourceNamespaceKeys).toEqual(expect.arrayContaining([siblingKey, hostKey]))
  expect(entry?.registry.names).toEqual(expect.arrayContaining(['nautilus', 'urchin']))
})
