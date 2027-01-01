// What `orca linear` prints for a bot that works under its own name, in the shape of the signed-in reads.
import type * as z from 'zod'
import { extractLinearInlineMedia } from '#shared/linear/inline-media'
import {
  LINEAR_COMMENT_BODY_CAP,
  clampLinearSearchLimit,
  type LinearIssueInclude,
  type LinearIssueRequest
} from '#shared/linear/agent-access'
import type {
  LinearIssueContextResult,
  LinearSearchResult,
  LinearTeamListResult
} from '#shared/linear/agent-result-types'
import type {
  LinearMcpIssueListRequest,
  LinearMcpIssueListResult
} from '#shared/linear/mcp-issue-list'
import { linearPriorityLabel } from '#shared/linear/priority-label'
import {
  LINEAR_OWN_NAME_COMMENTS_MAX,
  LINEAR_OWN_NAME_SEARCH_MAX,
  LinearOwnNameIssue,
  LinearOwnNameIssues,
  LinearOwnNameTeams
} from '#shared/connectors/linear-own-name'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import {
  notUnderOwnName,
  type LinearOwnName
} from '../../../../../bots/connectors/bot-linear-own-name'
import { collectionMeta } from '../../../../../linear/issues/context/issue-context-graphql'
import { linearError } from '../../../../../linear/issues/context/linear-access-errors'
import {
  issueContextResult,
  linearIssueReference
} from '../../../../../linear/issues/context/read-issue-context'
import { assertResolvedIssueMatchesOrganization } from '../../../../../linear/issues/context/workspace-selector-resolution'
import type { OrcaRuntimeService } from '../../../../orca-runtime'

type OwnNameIssue = z.infer<typeof LinearOwnNameIssue>['issue']

const shown = (issue: OwnNameIssue) => ({
  ...issue,
  priorityLabel: linearPriorityLabel(issue.priority)
})

export async function issueUnderOwnName(
  own: LinearOwnName,
  request: LinearIssueRequest,
  runtime: OrcaRuntimeService
): Promise<LinearIssueContextResult> {
  const { identifier, organizationUrlKey, currentLink } = await linearIssueReference(
    request,
    (context) => runtime.linearResolveCurrentIssue(context)
  )
  if (currentLink?.workspaceId && currentLink.workspaceId !== own.workspace.id) {
    throw linearError(
      'linear_invalid_workspace',
      `That issue is in another Linear workspace: pass --workspace ${currentLink.workspaceId}.`
    )
  }
  const { issue, comments, olderComments } = await own.ask(
    { op: 'issue', issue: identifier, ...(request.include.comments ? { comments: true } : {}) },
    LinearOwnNameIssue
  )
  assertResolvedIssueMatchesOrganization({ organizationUrlKey }, issue, {})
  return issueContextResult(
    {
      issue: shown(issue),
      workspace: { id: own.workspace.id, organizationName: own.workspace.name }
    },
    request,
    currentLink,
    async (result, includeErrors, sections) => {
      if (comments) {
        result.comments = comments.map(({ author, body, ...comment }) => {
          const inlineMedia = extractLinearInlineMedia(body, 'comment', comment.id)
          return {
            ...comment,
            body: sliceAtCodeUnitLimit(body, LINEAR_COMMENT_BODY_CAP),
            bodyTruncated: body.length > LINEAR_COMMENT_BODY_CAP,
            ...(inlineMedia.length > 0 ? { inlineMedia } : {}),
            user: author ? { displayName: author } : null
          }
        })
        sections.comments = collectionMeta(
          comments.length,
          LINEAR_OWN_NAME_COMMENTS_MAX,
          olderComments
        )
      }
      const others: LinearIssueInclude[] = ['children', 'attachments', 'relations', 'activity']
      for (const include of others.filter((name) => request.include[name])) {
        includeErrors.push({
          include,
          code: 'linear_permission_denied',
          message: `not read under ${own.bot.name}'s own name`
        })
      }
    }
  )
}

export async function searchUnderOwnName(
  own: LinearOwnName,
  request: { query: string; limit?: number }
): Promise<LinearSearchResult> {
  const limit = clampLinearSearchLimit(request.limit)
  const { issues, more } = await own.ask(
    { op: 'search', query: request.query, limit },
    LinearOwnNameIssues
  )
  return {
    issues: issues.map((issue) => ({ ...shown(issue), workspace: own.workspace })),
    truncated: more,
    meta: {
      query: request.query,
      workspaceId: own.workspace.id,
      limit,
      returned: issues.length,
      limitReached: more,
      partial: false,
      workspaceErrors: []
    }
  }
}

export async function issueListUnderOwnName(
  own: LinearOwnName,
  { team, query, limit: asked, ...others }: LinearMcpIssueListRequest
): Promise<LinearMcpIssueListResult> {
  const allowed = { ...others, workspaceId: undefined, orderBy: others.orderBy === 'createdAt' }
  if (Object.values(allowed).some(Boolean) || others.priority !== undefined) {
    throw notUnderOwnName(own)
  }
  const limit = Math.min(asked ?? LINEAR_OWN_NAME_SEARCH_MAX, LINEAR_OWN_NAME_SEARCH_MAX)
  const { issues, more } = await own.ask(
    { op: 'search', ...(query ? { query } : {}), ...(team ? { team } : {}), limit },
    LinearOwnNameIssues
  )
  return {
    issues: issues.map((issue) => ({ ...shown(issue), workspace: own.workspace })),
    truncated: more,
    meta: {
      limit,
      returned: issues.length,
      hasMore: more,
      orderBy: 'updatedAt',
      workspaceId: own.workspace.id,
      partial: false,
      workspaceErrors: []
    }
  }
}

export async function teamsUnderOwnName(own: LinearOwnName): Promise<LinearTeamListResult> {
  const { teams } = await own.ask({ op: 'teams' }, LinearOwnNameTeams)
  return {
    teams: teams.map((team) => ({ ...team, workspace: own.workspace })),
    meta: {
      workspaceId: own.workspace.id,
      returned: teams.length,
      partial: false,
      workspaceErrors: []
    }
  }
}
