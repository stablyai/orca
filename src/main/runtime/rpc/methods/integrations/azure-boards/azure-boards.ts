import {
  AzureBoardsRepo,
  AzureBoardsSearch,
  AzureBoardsWorkItem,
  AzureBoardsWorkItemAssigneeSet,
  AzureBoardsWorkItemCommentAdd,
  AzureBoardsWorkItemComments,
  AzureBoardsWorkItemStateSet
} from '../../../../../../shared/rpc-contract/azure-boards/azure-boards-params'
import { defineMethod } from '../../../core'

// Calls read and write with this host owner's own Azure DevOps sign-in, so only the owner may make them.
const OWNER_ONLY_CALLERS = { phone: 'refused', teammate: 'refused' } as const

// Reads are GETs or a WIQL POST; the three writes require `confirm: true` and spend a daily budget.
export const AZURE_BOARDS_METHODS = [
  defineMethod({
    name: 'azureBoards.connection',
    callers: OWNER_ONLY_CALLERS,
    permission: 'workspace',
    share: 'not-shared',
    params: AzureBoardsRepo,
    handler: async (params, { runtime }) => runtime.getAzureBoardsConnection(params.repo)
  }),
  defineMethod({
    name: 'azureBoards.workItem',
    callers: OWNER_ONLY_CALLERS,
    permission: 'workspace',
    share: 'not-shared',
    params: AzureBoardsWorkItem,
    handler: async (params, { runtime }) => runtime.getAzureBoardsWorkItem(params.repo, params.id)
  }),
  defineMethod({
    name: 'azureBoards.workItemComments',
    callers: OWNER_ONLY_CALLERS,
    permission: 'workspace',
    share: 'not-shared',
    params: AzureBoardsWorkItemComments,
    handler: async (params, { runtime }) =>
      runtime.listAzureBoardsWorkItemComments(params.repo, params.id, params.limit)
  }),
  defineMethod({
    name: 'azureBoards.search',
    callers: OWNER_ONLY_CALLERS,
    permission: 'workspace',
    share: 'not-shared',
    params: AzureBoardsSearch,
    handler: async (params, { runtime }) =>
      runtime.searchAzureBoardsWorkItems(params.repo, params.wiql, params.limit)
  }),
  defineMethod({
    name: 'azureBoards.assigned',
    callers: OWNER_ONLY_CALLERS,
    permission: 'workspace',
    share: 'not-shared',
    params: AzureBoardsRepo,
    handler: async (params, { runtime }) => runtime.listAzureBoardsAssignedWorkItems(params.repo)
  }),
  defineMethod({
    name: 'azureBoards.teams',
    callers: OWNER_ONLY_CALLERS,
    permission: 'workspace',
    share: 'not-shared',
    params: AzureBoardsRepo,
    handler: async (params, { runtime }) => runtime.listAzureBoardsTeams(params.repo)
  }),
  defineMethod({
    name: 'azureBoards.addComment',
    callers: OWNER_ONLY_CALLERS,
    permission: 'workspace',
    share: 'not-shared',
    params: AzureBoardsWorkItemCommentAdd,
    handler: async (params, { runtime }) =>
      runtime.addAzureBoardsWorkItemComment(params.repo, params.id, params.text)
  }),
  defineMethod({
    name: 'azureBoards.setState',
    callers: OWNER_ONLY_CALLERS,
    permission: 'workspace',
    share: 'not-shared',
    params: AzureBoardsWorkItemStateSet,
    handler: async (params, { runtime }) =>
      runtime.setAzureBoardsWorkItemState(params.repo, params.id, params.state, params.expectedRev)
  }),
  defineMethod({
    name: 'azureBoards.setAssignee',
    callers: OWNER_ONLY_CALLERS,
    permission: 'workspace',
    share: 'not-shared',
    params: AzureBoardsWorkItemAssigneeSet,
    handler: async (params, { runtime }) =>
      runtime.setAzureBoardsWorkItemAssignee(
        params.repo,
        params.id,
        params.assignee,
        params.expectedRev
      )
  })
]
