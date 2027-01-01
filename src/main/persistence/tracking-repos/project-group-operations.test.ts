import { expect, it } from 'vitest'
import { getDefaultPersistedState } from '#shared/orca-profiles/constants'
import { ProjectGroupUpdate } from '#shared/rpc-contract/projects/repo-params'
import type { RepoHookSettings } from '#shared/workspace-setup/orca-yaml-hook-types'
import { ProjectGroupUpdateArgs } from '../../ipc/repos/project-group-ipc-arg-schemas'
import { ProjectGroupPersistenceOperations } from './project-group-operations'

const steps = ['make new']
const saved: RepoHookSettings = {
  mode: 'auto',
  setupRunPolicy: 'ask',
  setupAgentStartupPolicy: 'start-immediately',
  commandSourcePolicy: 'local-only',
  scripts: { setup: 'make new', devcontainerCommands: steps, archive: 'make clean' }
}

it.each([
  ['this app', ProjectGroupUpdateArgs],
  ['a paired app', ProjectGroupUpdate]
])('changes only the hook setting that %s sends', (_from, schema) => {
  const operations = new ProjectGroupPersistenceOperations({
    runtime: { state: getDefaultPersistedState('/home/me') },
    scheduleSave: () => {},
    removeWorkspaceLineageForRemovedFolder: () => {},
    pruneMobileClientTabSelections: () => {}
  })
  const { id } = operations.createProjectGroup({ name: 'g', createdFrom: 'manual' })
  const save = (change: object) => {
    operations.updateProjectGroup(id, { hookSettings: structuredClone(saved) })
    const { groupId, updates } = schema.parse({ groupId: id, updates: change })
    return operations.updateProjectGroup(groupId, updates)?.hookSettings
  }
  expect(save({ name: 'renamed' })).toEqual(saved)
  expect(save({ setupRunPolicy: 'skip-by-default' })).toEqual({
    ...saved,
    setupRunPolicy: 'skip-by-default'
  })
  expect(save({ setupAgentStartupPolicy: 'wait-for-setup' })).toEqual({
    ...saved,
    setupAgentStartupPolicy: 'wait-for-setup'
  })
  expect(save({ commandSourcePolicy: 'run-both' })).toEqual({
    ...saved,
    commandSourcePolicy: 'run-both'
  })
  expect(save({ archiveScript: '' })).toEqual({
    ...saved,
    scripts: { setup: 'make new', devcontainerCommands: steps, archive: '' }
  })
  expect(save({ setupScript: 'make other' })).toEqual({
    ...saved,
    scripts: { setup: 'make other', archive: 'make clean' }
  })
})
