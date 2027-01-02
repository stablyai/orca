import { defineMethod } from '../../../core'
import { linearError } from '../../../../../linear/issues/context/linear-access-errors'
import type { LinearAgentWriteTarget } from '../../../../integrations/linear/linear-agent-write-target'
import { isLinearUuid } from '#shared/linear/uuid'
import {
  isSameLinearIssue,
  WAKING_PLACE_REFUSAL,
  wakingLinearIssue,
  withAskedBy
} from '../../../../../bots/access/bot-owner-writes'
import {
  inBotsLinearWorkspace,
  underLinearOwnName
} from '../../../../../bots/connectors/bot-linear-own-name'
import { namedIn } from './linear-own-name-methods'
import {
  commentUnderOwnName,
  createUnderOwnName,
  statusUnderOwnName,
  taskUnderOwnName
} from './linear-own-name-writes'
import { issueUnderOwnName, searchUnderOwnName, teamsUnderOwnName } from './linear-own-name-reads'
import { readBotWriteTurn } from '../../bots/access/write-turn'
import {
  AgentIssueContext,
  AgentSearchIssues,
  LinearCommentDelete,
  LinearCommentEdit,
  LinearCurrentContext,
  LinearIssueAddComment,
  LinearIssueAttachLink,
  LinearIssueCreate,
  LinearIssueList,
  LinearIssueRelationWrite,
  LinearIssueSetState,
  LinearIssueUpdateTask,
  LinearProjectList,
  LinearSaveIssue,
  LinearTeamLookup,
  LinearWorkspaceRead
} from '#shared/rpc-contract/linear/linear-agent-access-params'

function parseLinearWriteId(writeId: string | undefined): string | undefined {
  if (writeId === undefined) {
    return undefined
  }
  if (!isLinearUuid(writeId)) {
    throw linearError('linear_invalid_write_id', '--write-id must be a UUID')
  }
  return writeId
}

export const LINEAR_AGENT_ACCESS_METHODS = [
  defineMethod({
    name: 'linear.saveIssue',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: LinearSaveIssue,
    handler: async (params, { runtime, signal }) =>
      runtime.linearSaveIssue({ ...params, writeId: parseLinearWriteId(params.writeId) }, signal)
  }),
  defineMethod({
    name: 'linear.agentSearchIssues',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'default-scope-host', teammate: 'refused' },
    params: AgentSearchIssues,
    handler: (params, context) =>
      underLinearOwnName(
        context,
        () => params,
        (own) => searchUnderOwnName(own, params),
        async () =>
          context.runtime.linearSearchForAgents(
            await inBotsLinearWorkspace(context, {
              query: params.query,
              limit: params.limit,
              workspaceId: params.workspaceId
            })
          )
      )
  }),
  defineMethod({
    name: 'linear.issueContext',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'default-scope-host', teammate: 'refused' },
    params: AgentIssueContext,
    handler: (params, context) =>
      underLinearOwnName(
        context,
        () => namedIn(params, context.runtime),
        (own) => issueUnderOwnName(own, params, context.runtime),
        () => context.runtime.linearIssueContext(params)
      )
  }),
  defineMethod({
    name: 'linear.agentTeamList',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: LinearWorkspaceRead,
    handler: (params, context) =>
      underLinearOwnName(
        context,
        () => params,
        teamsUnderOwnName,
        async () =>
          context.runtime.linearTeamListForAgents(await inBotsLinearWorkspace(context, params))
      )
  }),
  defineMethod({
    name: 'linear.agentTeamMembers',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: LinearTeamLookup,
    handler: async (params, { runtime }) => runtime.linearTeamMembersForAgents(params)
  }),
  defineMethod({
    name: 'linear.agentTeamStates',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: LinearTeamLookup,
    handler: async (params, { runtime }) => runtime.linearTeamStatesForAgents(params)
  }),
  defineMethod({
    name: 'linear.agentTeamLabels',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: LinearTeamLookup,
    handler: async (params, { runtime }) => runtime.linearTeamLabelsForAgents(params)
  }),
  defineMethod({
    name: 'linear.agentIssueList',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: LinearIssueList,
    handler: async (params, context) =>
      context.runtime.linearIssueListForAgents(
        // A team is looked for in every workspace.
        params.teamInput ? params : await inBotsLinearWorkspace(context, params),
        context.signal
      )
  }),
  defineMethod({
    name: 'linear.agentProjectList',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: LinearProjectList,
    handler: async (params, context) =>
      context.runtime.linearProjectListForAgents(
        await inBotsLinearWorkspace(context, params),
        context.signal
      )
  }),
  defineMethod({
    name: 'linear.resolveCurrentIssue',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: LinearCurrentContext,
    handler: async (params, { runtime }) => runtime.linearResolveCurrentIssue(params)
  }),
  defineMethod({
    name: 'linear.issueSetState',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: LinearIssueSetState,
    handler: (params, context) =>
      underLinearOwnName(
        context,
        () => namedIn(params, context.runtime),
        (own) => statusUnderOwnName(own, params, context.runtime),
        () => context.runtime.linearIssueSetState(params, context.signal)
      )
  }),
  defineMethod({
    name: 'linear.issueUpdateTask',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: LinearIssueUpdateTask,
    handler: (params, context) =>
      underLinearOwnName(
        context,
        () => namedIn(params, context.runtime),
        (own) => taskUnderOwnName(own, params, context.runtime),
        () => context.runtime.linearIssueUpdateTask(params, context.signal)
      )
  }),
  defineMethod({
    name: 'linear.issueRelationWrite',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: LinearIssueRelationWrite,
    handler: async (params, { runtime, signal }) => runtime.linearIssueRelationWrite(params, signal)
  }),
  defineMethod({
    name: 'linear.issueAddComment',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: LinearIssueAddComment,
    handler: async ({ callerSessionId, ...params }, context) => {
      const { runtime, signal, pairedDeviceId } = context
      const write = await readBotWriteTurn(runtime, callerSessionId, pairedDeviceId).catch(
        (error: unknown) => {
          console.warn('[bots] could not read the turn for a Linear comment', error)
          return null
        }
      )
      const request = { ...params, writeId: parseLinearWriteId(params.writeId) }
      return underLinearOwnName(
        context,
        () => namedIn(params, runtime),
        (own) => commentUnderOwnName(own, request, write, runtime),
        async () => {
          // Only a run a Linear issue woke pays for this read: its answer there is `orca bot reply`.
          const waking = wakingLinearIssue(write)
          let target: LinearAgentWriteTarget | undefined
          if (waking) {
            target = await runtime.resolveLinearAgentWriteTarget(params, signal)
            if (isSameLinearIssue(waking, target.issue.identifier)) {
              throw linearError('linear_waking_issue', WAKING_PLACE_REFUSAL)
            }
          }
          return runtime.linearIssueAddComment(
            { ...request, body: withAskedBy(params.body, write) },
            signal,
            target
          )
        }
      )
    }
  }),
  defineMethod({
    name: 'linear.commentEdit',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: LinearCommentEdit,
    handler: async (params, { runtime, signal }) => runtime.linearCommentEdit(params, signal)
  }),
  defineMethod({
    name: 'linear.commentDelete',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: LinearCommentDelete,
    handler: async (params, { runtime, signal }) => runtime.linearCommentDelete(params, signal)
  }),
  defineMethod({
    name: 'linear.issueAttachLink',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: LinearIssueAttachLink,
    handler: async (params, { runtime, signal }) =>
      runtime.linearIssueAttachLink(
        { ...params, writeId: parseLinearWriteId(params.writeId) },
        signal
      )
  }),
  defineMethod({
    name: 'linear.issueCreate',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: LinearIssueCreate,
    handler: async (params, context) => {
      const request = { ...params, writeId: parseLinearWriteId(params.writeId) }
      return underLinearOwnName(
        context,
        // A parent's link names its workspace, as an issue's does for a comment.
        () =>
          namedIn(
            { ...params, input: params.parentInput, current: params.parentCurrent },
            context.runtime
          ),
        (own) => createUnderOwnName(own, request, context.runtime),
        () => context.runtime.linearIssueCreate(request, context.signal)
      )
    }
  })
]
