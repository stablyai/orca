import { defineMethod } from '../../core'
import { withoutInlineIcon } from '#shared/sidebar-list/catalog/mobile-project-sections-contract'
import { projectRepoVisibilityForClient } from '../../workspace-client-views/repo-visibility-projection'
import {
  ProjectGroupHooksCheck,
  ProjectGroupCreate,
  ProjectGroupImportNested,
  ProjectGroupMoveProject,
  ProjectGroupScanNested,
  ProjectGroupSelector,
  ProjectGroupUpdate,
  ProjectGroupUpdateMany
} from '../../../../../shared/rpc-contract/projects/repo-params'
import { MEMBER_FILTERED } from '../../callers/rpc-method-callers'

export const PROJECT_GROUP_METHODS = [
  defineMethod({
    name: 'projectGroup.checkHooks',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ProjectGroupHooksCheck,
    handler: (params, { runtime }) =>
      runtime.checkProjectGroupHooks(params.groupId, { background: params.background })
  }),
  defineMethod({
    name: 'projectGroup.list',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: MEMBER_FILTERED },
    params: null,
    handler: (_params, { runtime, clientKind }) => {
      const groups = runtime.listVisibleProjectGroups()
      // A phone reads uploads through sidebarInputs.repoIcons; inline they add hundreds of KB.
      return { groups: clientKind === 'mobile' ? groups.map(withoutInlineIcon) : groups }
    }
  }),
  defineMethod({
    name: 'projectGroup.create',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ProjectGroupCreate,
    handler: async (params, { runtime }) => ({
      group: await runtime.createProjectGroup(params)
    })
  }),
  defineMethod({
    name: 'projectGroup.update',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ProjectGroupUpdate,
    handler: async (params, { runtime }) => ({
      group: await runtime.updateProjectGroup(params.groupId, params.updates)
    })
  }),
  defineMethod({
    name: 'projectGroup.delete',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ProjectGroupSelector,
    handler: async (params, { runtime }) => runtime.deleteProjectGroup(params.groupId)
  }),
  defineMethod({
    name: 'projectGroup.updateMany',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ProjectGroupUpdateMany,
    handler: async (params, { runtime }) => ({
      groups: await runtime.updateProjectGroups(params.mutations)
    })
  }),
  defineMethod({
    name: 'projectGroup.moveProject',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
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
    callers: { phone: 'refused', teammate: 'refused' },
    params: ProjectGroupScanNested,
    handler: async (params, { runtime }) => runtime.scanNestedRepos(params.path)
  }),
  defineMethod({
    name: 'projectGroup.importNested',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ProjectGroupImportNested,
    handler: async (params, { runtime }) => runtime.importNestedRepos(params)
  })
]
