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
import { LINEAR_ISSUE_API_PAGE_SIZE_MAX } from '#shared/linear/issue-read-limits'
import { linearPriorityLabel } from '#shared/linear/priority-label'
import {
  LINEAR_OWN_NAME_COMMENTS_MAX,
  LinearOwnNameIssue,
  LinearOwnNameIssues,
  LinearOwnNameTeams
} from '#shared/connectors/linear-own-name'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import {
  notUnderOwnName,
  type LinearOwnName
} from '../../../../../bots/connectors/bot-linear-own-name'
import {
  collectionMeta,
  pickSearchIssue
} from '../../../../../linear/issues/context/issue-context-graphql'
import {
  LinearAgentAccessError,
  linearError
} from '../../../../../linear/issues/context/linear-access-errors'
import {
  issueContextResult,
  linearIssueReference
} from '../../../../../linear/issues/context/read-issue-context'
import { assertResolvedIssueMatchesOrganization } from '../../../../../linear/issues/context/workspace-selector-resolution'
import {
  encodeIssueListCursor,
  resolveIssueListCursor
} from '../../../../../linear/issues/mcp-issue-list-cursor'
import { linearUncappedReadDeadline } from '../../../../../linear/requests/linear-read-budget'
import type { OrcaRuntimeService } from '../../../../orca-runtime'

type OwnNameIssue = z.infer<typeof LinearOwnNameIssue>['issue']

const placeOf = ({ workspace: { id, name } }: LinearOwnName) => ({ id, name })

const shown = (issue: OwnNameIssue) => ({
  ...issue,
  priorityLabel: linearPriorityLabel(issue.priority)
})

/** The issue a request names, in the workspace the bot works in and no other. */
export async function issueNamed(
  own: LinearOwnName,
  request: Parameters<typeof linearIssueReference>[0],
  runtime: OrcaRuntimeService
): ReturnType<typeof linearIssueReference> {
  const named = await linearIssueReference(request, (context) =>
    runtime.linearResolveCurrentIssue(context)
  )
  const { currentLink, organizationUrlKey: urlKey } = named
  const isElsewhere = currentLink?.workspaceId
    ? currentLink.workspaceId !== own.workspace.id
    : Boolean(urlKey && own.workspace.urlKey) &&
      urlKey?.toLowerCase() !== own.workspace.urlKey?.toLowerCase()
  if (isElsewhere) {
    throw linearError(
      'linear_invalid_workspace',
      `That issue is in another Linear workspace than ${own.workspace.name}.`
    )
  }
  if (urlKey && !own.workspace.urlKey && !currentLink?.workspaceId) {
    // A link kept by an older Orca doesn't say its address, but the issue itself does.
    const { issue } = await own.ask({ op: 'issue', issue: named.identifier }, LinearOwnNameIssue)
    assertResolvedIssueMatchesOrganization({ organizationUrlKey: urlKey }, issue, {})
  }
  return named
}

export async function issueUnderOwnName(
  own: LinearOwnName,
  request: LinearIssueRequest,
  runtime: OrcaRuntimeService
): Promise<LinearIssueContextResult> {
  const { identifier, currentLink } = await issueNamed(own, request, runtime)
  const { issue, comments, olderComments } = await own.ask(
    { op: 'issue', issue: identifier, ...(request.include.comments ? { comments: true } : {}) },
    LinearOwnNameIssue
  )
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
    issues: issues.map((issue) => ({ ...pickSearchIssue(shown(issue)), workspace: placeOf(own) })),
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
  request: LinearMcpIssueListRequest
): Promise<LinearMcpIssueListResult> {
  const { team, query, limit = null, cursor: _cursor, ...others } = request
  const unknown = { ...others, workspaceId: undefined, orderBy: others.orderBy === 'createdAt' }
  if (Object.values(unknown).some(Boolean) || others.priority !== undefined) {
    throw notUnderOwnName(own)
  }
  const issues: LinearMcpIssueListResult['issues'] = []
  let after = resolveIssueListCursor(request).linearCursor
  let hasMore = true
  let failure: LinearAgentAccessError | undefined
  const deadline = linearUncappedReadDeadline()
  // As with a person's sign-in: every match without --limit, as far as the time goes.
  while (hasMore && (limit === null || issues.length < limit) && Date.now() < deadline) {
    const first = Math.min((limit ?? Infinity) - issues.length, LINEAR_ISSUE_API_PAGE_SIZE_MAX)
    const work = { op: 'search' as const, query, team, limit: first, after }
    let page: z.infer<typeof LinearOwnNameIssues>
    try {
      page = await own.ask(work, LinearOwnNameIssues)
    } catch (error) {
      // What was read stays, with why it ends there and the place to go on from.
      if (issues.length === 0 || !(error instanceof LinearAgentAccessError)) {
        throw error
      }
      failure = error
      break
    }
    issues.push(...page.issues.map((issue) => ({ ...shown(issue), workspace: placeOf(own) })))
    hasMore = page.more
    if (!page.next) {
      after = undefined
      break
    }
    after = page.next
  }
  return {
    issues,
    truncated: hasMore,
    meta: {
      limit,
      returned: issues.length,
      hasMore,
      ...(hasMore && after ? { nextCursor: encodeIssueListCursor(own.workspace.id, after) } : {}),
      orderBy: 'updatedAt',
      workspaceId: own.workspace.id,
      partial: failure !== undefined,
      workspaceErrors: failure
        ? [{ workspace: placeOf(own), code: failure.code, message: failure.message }]
        : []
    }
  }
}

export async function teamsUnderOwnName(own: LinearOwnName): Promise<LinearTeamListResult> {
  const { teams } = await own.ask({ op: 'teams' }, LinearOwnNameTeams)
  return {
    teams: teams.map((team) => ({ ...team, workspace: placeOf(own) })),
    meta: {
      workspaceId: own.workspace.id,
      returned: teams.length,
      partial: false,
      workspaceErrors: []
    }
  }
}
