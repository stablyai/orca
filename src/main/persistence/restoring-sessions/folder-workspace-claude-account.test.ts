import { expect, it } from 'vitest'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import { emptyTerminalSessionProfile } from '../terminal-topology/testing/terminal-topology-profile-fixture'
import { FolderWorkspacePersistenceOperations } from './folder-workspace-operations'

it('saves and clears the Claude account chosen for a folder', () => {
  const state: PersistedState = {
    ...JSON.parse(emptyTerminalSessionProfile()),
    folderWorkspaces: [{ id: 'f1', projectGroupId: 'g1', name: 'notes', folderPath: '/notes' }]
  }
  const saved: unknown[] = []
  const operations = new FolderWorkspacePersistenceOperations({
    state,
    scheduleSave: () => saved.push(JSON.parse(JSON.stringify(state.folderWorkspaces?.[0]))),
    removeWorkspaceLineageForRemovedFolder: () => {},
    pruneMobileClientTabSelections: () => {},
    hydrateRepo: (repo) => repo
  })
  const claudeAccount = { kind: 'managed' as const, accountId: 'work' }

  operations.updateFolderWorkspace('f1', { claudeAccount })
  operations.updateFolderWorkspace('f1', { name: 'renamed' })
  operations.updateFolderWorkspace('f1', { claudeAccount: null })

  expect(saved[0]).toMatchObject({ claudeAccount })
  expect(saved[1]).toMatchObject({ name: 'renamed', claudeAccount })
  expect(saved[2]).not.toHaveProperty('claudeAccount')
})
