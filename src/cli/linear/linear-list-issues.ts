import type { LinearMcpIssueListRequest } from '#shared/linear/mcp-issue-list'
import type { CommandHandler } from '../dispatch/dispatch'
import {
  getOptionalNonNegativeIntegerFlag,
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag
} from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { formatLinearMcpIssueList, printLinearMcpIssueListWarnings } from './linear-format'
import { RuntimeClientError } from '../runtime/connection/types'

export const runLinearListIssues: CommandHandler = async ({ flags, client, json }) => {
  const priority = getOptionalNonNegativeIntegerFlag(flags, 'priority')
  if (priority !== undefined && priority > 4) {
    throw new RuntimeClientError('invalid_argument', '--priority must be between 0 and 4')
  }
  const request: LinearMcpIssueListRequest = {
    team: getOptionalStringFlag(flags, 'team'),
    cycle: getOptionalStringFlag(flags, 'cycle'),
    label: getOptionalStringFlag(flags, 'label'),
    limit: getOptionalPositiveIntegerFlag(flags, 'limit'),
    query: getOptionalStringFlag(flags, 'query'),
    state: getOptionalStringFlag(flags, 'state'),
    cursor: getOptionalStringFlag(flags, 'cursor'),
    orderBy: getOrderBy(flags),
    project: getOptionalStringFlag(flags, 'project'),
    release: getOptionalStringFlag(flags, 'release'),
    assignee: getOptionalStringFlag(flags, 'assignee'),
    delegate: getOptionalStringFlag(flags, 'delegate'),
    parentId: getOptionalStringFlag(flags, 'parent-id'),
    priority,
    createdAt: getOptionalStringFlag(flags, 'created-at'),
    updatedAt: getOptionalStringFlag(flags, 'updated-at'),
    includeArchived: flags.get('include-archived') === true,
    // Older hosts reject unknown params, so send this only when asked.
    ...(flags.get('relations') === true ? { relations: true } : {}),
    workspaceId: getOptionalStringFlag(flags, 'workspace')
  }
  const response = await client.call('linear.mcpListIssues', request)
  if (!json) {
    printLinearMcpIssueListWarnings(response.result)
  }
  printResult(response, json, formatLinearMcpIssueList)
}

function getOrderBy(flags: Map<string, string | boolean>): LinearMcpIssueListRequest['orderBy'] {
  const value = getOptionalStringFlag(flags, 'order-by')
  if (value === undefined || value === 'createdAt' || value === 'updatedAt') {
    return value
  }
  throw new RuntimeClientError('invalid_argument', '--order-by must be createdAt or updatedAt')
}
