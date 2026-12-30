import { expect, it } from 'vitest'
import { getDefaultPersistedState } from '#shared/orca-profiles/constants'
import { ProjectGroupUpdate } from '#shared/rpc-contract/projects/repo-params'
import { ProjectGroupUpdateArgs } from '../../ipc/repos/project-group-ipc-arg-schemas'
import { ProjectGroupPersistenceOperations } from './project-group-operations'

it.each([
  ['this app', ProjectGroupUpdateArgs],
  ['a paired app', ProjectGroupUpdate]
])('keeps the other setup settings when %s saves only when the agent starts', (_from, schema) => {
  const operations = new ProjectGroupPersistenceOperations({
    state: getDefaultPersistedState('/home/me'),
    scheduleSave: () => {},
    removeWorkspaceLineageForRemovedFolder: () => {},
    pruneMobileClientTabSelections: () => {}
  })
  const { id } = operations.createProjectGroup({ name: 'g', createdFrom: 'manual' })
  operations.updateProjectGroup(id, {
    hookSettings: {
      mode: 'auto',
      setupRunPolicy: 'ask',
      commandSourcePolicy: 'local-only',
      scripts: { setup: 'make new', archive: 'make clean' }
    }
  })
  const { groupId, updates } = schema.parse({
    groupId: id,
    updates: { setupAgentStartupPolicy: 'wait-for-setup' }
  })
  expect(operations.updateProjectGroup(groupId, updates)?.hookSettings).toEqual({
    mode: 'auto',
    setupRunPolicy: 'ask',
    setupAgentStartupPolicy: 'wait-for-setup',
    commandSourcePolicy: 'local-only',
    scripts: { setup: 'make new', archive: 'make clean' }
  })
})
