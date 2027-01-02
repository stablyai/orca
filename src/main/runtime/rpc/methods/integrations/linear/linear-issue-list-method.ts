import type { z } from 'zod'
import { defineMethod } from '../../../core'
import {
  inBotsLinearWorkspace,
  underLinearOwnName
} from '../../../../../bots/connectors/bot-linear-own-name'
import { resolveIssueListCursor } from '../../../../../linear/issues/mcp-issue-list-cursor'
import { issueListUnderOwnName } from './linear-own-name-reads'
import { withoutHiddenRefusals } from './linear-refused-workspaces'
import { ListIssues, McpListIssues } from '#shared/rpc-contract/linear/linear-issue-list-params'

export const LINEAR_ISSUE_LIST_METHOD = defineMethod({
  name: 'linear.listIssues',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'default-scope-host', teammate: 'refused' },
  params: ListIssues,
  handler: async (params, context) => {
    if (isMcpIssueListRequest(params)) {
      return context.runtime.linearMcpIssueList(params)
    }
    return withoutHiddenRefusals(
      context.runtime.linearListIssues(params?.filter, params?.limit, params?.workspaceId, {
        attributeFilter: params?.attributeFilter,
        teamIds: params?.teamIds
      }),
      params?.workspaceId,
      context
    )
  }
})

export const LINEAR_MCP_ISSUE_LIST_METHOD = defineMethod({
  name: 'linear.mcpListIssues',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'default-scope-host', teammate: 'refused' },
  params: McpListIssues,
  handler: (params, context) =>
    underLinearOwnName(
      context,
      () => resolveIssueListCursor(params),
      (own) => issueListUnderOwnName(own, params),
      async () =>
        context.runtime.linearMcpIssueList(
          // A cursor names its workspace.
          params.cursor ? params : await inBotsLinearWorkspace(context, params)
        )
    )
})

const MCP_ISSUE_LIST_KEYS = [
  'team',
  'cycle',
  'label',
  'query',
  'state',
  'cursor',
  'orderBy',
  'project',
  'release',
  'assignee',
  'delegate',
  'parentId',
  'priority',
  'createdAt',
  'updatedAt',
  'includeArchived'
] as const

function isMcpIssueListRequest(
  params: z.infer<typeof ListIssues>
): params is z.infer<typeof McpListIssues> {
  return Boolean(params && MCP_ISSUE_LIST_KEYS.some((key) => key in params))
}
