import { rememberClientWrite } from '../../client-writes/client-write-answers'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../../core'
import { isPersonRpcCaller } from '../../../callers/rpc-caller-identity'
import { assertIntegrationCredentialCaller } from '../../../callers/integration-credential-caller'
import { LINEAR_PROJECT_CREATE_METHOD } from './linear-project-create'
import { LINEAR_ISSUE_LIST_METHOD, LINEAR_MCP_ISSUE_LIST_METHOD } from './linear-issue-list-method'
import {
  ChooseConnection,
  Connect,
  CreateIssue,
  CustomViewContents,
  CustomViewId,
  IssueComment,
  IssueId,
  IssueUpdate,
  LinearIssueCommentsParams,
  ListCustomViews,
  ListProjects,
  ProjectId,
  ProjectIssues,
  SearchIssues,
  SelectWorkspace,
  TeamId,
  WorkspaceSelection
} from '../../../../../../shared/rpc-contract/linear/linear-params'

// No Settings path: a card there changes the app's default host, which may not be this server.
const LINEAR_ACCESS_CHANGE_REFUSAL =
  "An agent's CLI cannot change this server's Linear access over a pairing. On the server itself, run the Orca CLI's `linear connect --environment local` with the API key on stdin."

function assertPersonChoosesConnection(context: RpcContext): void {
  if (
    !isPersonRpcCaller(context) ||
    context.orchestrationCaller !== undefined ||
    context.callerScope?.kind === 'mobile'
  ) {
    throw new InvalidArgumentError(
      'Only the user can choose how Orca connects to Linear, on a computer in Settings > Integrations > Linear.'
    )
  }
}

export const LINEAR_METHODS = [
  defineMethod({
    name: 'linear.connect',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'default-scope-host', teammate: 'refused' },
    params: Connect,
    handler: async (params, context) => {
      assertIntegrationCredentialCaller(context, LINEAR_ACCESS_CHANGE_REFUSAL)
      if ('viaClaude' in params) {
        assertPersonChoosesConnection(context)
        return context.runtime.linearConnectViaClaude()
      }
      return context.runtime.linearConnect(params.apiKey.trim())
    }
  }),
  defineMethod({
    name: 'linear.chooseConnection',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ChooseConnection,
    handler: async (params, context) => {
      assertPersonChoosesConnection(context)
      return context.runtime.linearChooseConnection(params.choice)
    }
  }),
  defineMethod({
    name: 'linear.disconnect',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorkspaceSelection,
    handler: async (params, context) => {
      assertIntegrationCredentialCaller(context, LINEAR_ACCESS_CHANGE_REFUSAL)
      return context.runtime.linearDisconnect(params?.workspaceId)
    }
  }),
  defineMethod({
    name: 'linear.selectWorkspace',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'default-scope-host', teammate: 'refused' },
    params: SelectWorkspace,
    handler: async (params, context) => {
      assertIntegrationCredentialCaller(context, LINEAR_ACCESS_CHANGE_REFUSAL)
      return context.runtime.linearSelectWorkspace(params.workspaceId.trim())
    }
  }),
  defineMethod({
    name: 'linear.status',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'default-scope-host', teammate: 'refused' },
    params: null,
    handler: async (_params, { runtime }) => runtime.linearStatus()
  }),
  defineMethod({
    name: 'linear.testConnection',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorkspaceSelection,
    // A test replaces the stored key on success and drops one the provider refuses.
    handler: async (params, context) => {
      assertIntegrationCredentialCaller(context, LINEAR_ACCESS_CHANGE_REFUSAL)
      return context.runtime.linearTestConnection(params?.workspaceId)
    }
  }),
  defineMethod({
    name: 'linear.searchIssues',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'default-scope-host', teammate: 'refused' },
    params: SearchIssues,
    handler: async (params, { runtime }) =>
      runtime.linearSearchIssues(params.query, params.limit, params.workspaceId)
  }),
  LINEAR_ISSUE_LIST_METHOD,
  LINEAR_MCP_ISSUE_LIST_METHOD,
  defineMethod({
    name: 'linear.createIssue',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'default-scope-host', teammate: 'refused' },
    params: CreateIssue,
    handler: (params, context) =>
      rememberClientWrite('linear.createIssue', params.clientWriteId, context, () =>
        context.runtime.linearCreateIssue(
          params.teamId.trim(),
          params.title.trim(),
          params.description?.trim() || undefined,
          params.workspaceId,
          params.parentIssueId,
          params.projectId,
          {
            stateId: params.stateId,
            priority: params.priority,
            assigneeId: params.assigneeId,
            labelIds: params.labelIds
          }
        )
      )
  }),
  defineMethod({
    name: 'linear.getIssue',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'default-scope-host', teammate: 'refused' },
    params: IssueId,
    handler: async (params, { runtime }) =>
      runtime.linearGetIssue(params.id.trim(), params.workspaceId)
  }),
  defineMethod({
    name: 'linear.updateIssue',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'default-scope-host', teammate: 'refused' },
    params: IssueUpdate,
    handler: async (params, { runtime }) =>
      runtime.linearUpdateIssue(params.id.trim(), params.updates, params.workspaceId)
  }),
  defineMethod({
    name: 'linear.addIssueComment',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'default-scope-host', teammate: 'refused' },
    params: IssueComment,
    handler: (params, context) =>
      rememberClientWrite('linear.addIssueComment', params.clientWriteId, context, async () =>
        context.runtime.linearAddIssueComment(
          params.issueId.trim(),
          params.body.trim(),
          params.workspaceId
        )
      )
  }),
  defineMethod({
    name: 'linear.issueComments',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'default-scope-host', teammate: 'refused' },
    params: LinearIssueCommentsParams,
    handler: async (params, { runtime }) =>
      runtime.linearIssueComments(params.issueId.trim(), params.workspaceId)
  }),
  defineMethod({
    name: 'linear.listTeams',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'default-scope-host', teammate: 'refused' },
    params: WorkspaceSelection,
    handler: async (params, { runtime }) => runtime.linearListTeams(params?.workspaceId)
  }),
  defineMethod({
    name: 'linear.listProjects',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'default-scope-host', teammate: 'refused' },
    params: ListProjects,
    handler: async (params, { runtime }) =>
      runtime.linearListProjects(params?.query, params?.limit, params?.workspaceId, params?.force)
  }),
  LINEAR_PROJECT_CREATE_METHOD,
  defineMethod({
    name: 'linear.getProject',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'default-scope-host', teammate: 'refused' },
    params: ProjectId,
    handler: async (params, { runtime }) =>
      runtime.linearGetProject(params.id.trim(), params.workspaceId.trim(), params.force)
  }),
  defineMethod({
    name: 'linear.listProjectIssues',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'default-scope-host', teammate: 'refused' },
    params: ProjectIssues,
    handler: async (params, { runtime }) =>
      runtime.linearListProjectIssues(
        params.projectId.trim(),
        params.limit,
        params.workspaceId.trim(),
        params.force
      )
  }),
  defineMethod({
    name: 'linear.listCustomViews',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'default-scope-host', teammate: 'refused' },
    params: ListCustomViews,
    handler: async (params, { runtime }) =>
      runtime.linearListCustomViews(params.model, params.limit, params.workspaceId, params.force)
  }),
  defineMethod({
    name: 'linear.getCustomView',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'default-scope-host', teammate: 'refused' },
    params: CustomViewId,
    handler: async (params, { runtime }) =>
      runtime.linearGetCustomView(
        params.viewId.trim(),
        params.model,
        params.workspaceId.trim(),
        params.force
      )
  }),
  defineMethod({
    name: 'linear.listCustomViewIssues',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'default-scope-host', teammate: 'refused' },
    params: CustomViewContents,
    handler: async (params, { runtime }) =>
      runtime.linearListCustomViewIssues(
        params.viewId.trim(),
        params.limit,
        params.workspaceId.trim(),
        params.force
      )
  }),
  defineMethod({
    name: 'linear.listCustomViewProjects',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'default-scope-host', teammate: 'refused' },
    params: CustomViewContents,
    handler: async (params, { runtime }) =>
      runtime.linearListCustomViewProjects(
        params.viewId.trim(),
        params.limit,
        params.workspaceId.trim(),
        params.force
      )
  }),
  defineMethod({
    name: 'linear.teamStates',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'default-scope-host', teammate: 'refused' },
    params: TeamId,
    handler: async (params, { runtime }) =>
      runtime.linearTeamStates(params.teamId.trim(), params.workspaceId)
  }),
  defineMethod({
    name: 'linear.teamLabels',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'default-scope-host', teammate: 'refused' },
    params: TeamId,
    handler: async (params, { runtime }) =>
      runtime.linearTeamLabels(params.teamId.trim(), params.workspaceId)
  }),
  defineMethod({
    name: 'linear.teamMembers',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'default-scope-host', teammate: 'refused' },
    params: TeamId,
    handler: async (params, { runtime }) =>
      runtime.linearTeamMembers(params.teamId.trim(), params.workspaceId)
  })
]
