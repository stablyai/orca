import { defineMethod } from '../../core'
import { projectRepoVisibilityForClient } from '../../workspace-client-views/repo-visibility-projection'
import {
  ProjectGroupHooksCheck,
  ProjectGroupCreate,
  ProjectGroupImportNested,
  ProjectGroupMoveProject,
  ProjectGroupScanNested,
  ProjectGroupSelector,
  ProjectGroupSetParent,
  ProjectGroupUpdate,
  ProjectGroupUpdateMany
} from '../../../../../shared/rpc-contract/projects/repo-params'

export const PROJECT_GROUP_METHODS = [
  defineMethod({
    name: 'projectGroup.checkHooks',
    permission: 'workspace',
    share: 'not-shared',
    params: ProjectGroupHooksCheck,
    handler: (params, { runtime }) =>
      runtime.checkProjectGroupHooks(params.groupId, { background: params.background })
  }),
  defineMethod({
    name: 'projectGroup.list',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: (_params, { runtime }) => ({ groups: runtime.listVisibleProjectGroups() })
  }),
  defineMethod({
    name: 'projectGroup.create',
    permission: 'workspace',
    share: 'not-shared',
    params: ProjectGroupCreate,
    handler: async (params, { runtime }) => ({
      group: await runtime.createProjectGroup(params)
    })
  }),
  defineMethod({
    name: 'projectGroup.update',
    permission: 'workspace',
    share: 'not-shared',
    params: ProjectGroupUpdate,
    handler: async (params, { runtime }) => ({
      group: await runtime.updateProjectGroup(params.groupId, params.updates)
    })
  }),
  // Older hosts answer method_not_found; the CLI then says the host must be updated to re-parent.
  defineMethod({
    name: 'projectGroup.setParent',
    permission: 'workspace',
    params: ProjectGroupSetParent,
    handler: async (params, { runtime }) => ({
      group: await runtime.setProjectGroupParent(params.groupId, params.parentGroupId)
    })
  }),
  defineMethod({
    name: 'projectGroup.delete',
    permission: 'workspace',
    share: 'not-shared',
    params: ProjectGroupSelector,
    handler: async (params, { runtime }) => runtime.deleteProjectGroup(params.groupId)
  }),
  defineMethod({
    name: 'projectGroup.updateMany',
    permission: 'workspace',
    share: 'not-shared',
    params: ProjectGroupUpdateMany,
    handler: async (params, { runtime }) => ({
      groups: await runtime.updateProjectGroups(params.mutations)
    })
  }),
  defineMethod({
    name: 'projectGroup.moveProject',
    permission: 'workspace',
    share: 'not-shared',
    params: ProjectGroupMoveProject,
    handler: async (params, context) => ({
      repo: projectRepoVisibilityForClient(
        await context.runtime.moveProjectToGroup(
          params.repo,
          params.groupId ?? null,
          params.order,
          params.connectionId
        ),
        context
      )
    })
  }),
  defineMethod({
    name: 'projectGroup.scanNested',
    permission: 'workspace',
    share: 'not-shared',
    params: ProjectGroupScanNested,
    handler: async (params, { runtime }) => runtime.scanNestedRepos(params.path)
  }),
  defineMethod({
    name: 'projectGroup.importNested',
    permission: 'workspace',
    share: 'not-shared',
    params: ProjectGroupImportNested,
    handler: async (params, { runtime }) => runtime.importNestedRepos(params)
  })
]
