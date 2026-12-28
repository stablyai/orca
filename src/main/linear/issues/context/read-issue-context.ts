import type {
  LinearCurrentIssueContextHints,
  LinearIssueRequest
} from '../../../../shared/linear/agent-access'
import type {
  LinearIssueChildNode,
  LinearIssueContextResult
} from '../../../../shared/linear/agent-result-types'
import { extractLinearInlineMedia } from '../../../../shared/linear/inline-media'
import { parseLinearIssueInput, type ParsedLinearIssueInput } from '../../../../shared/linear/links'
import { isLinearUuid } from '../../../../shared/linear/uuid'
import { resolveIssue, type ResolvedIssue } from './issue-context-resolution'
import { assertResolvedIssueMatchesOrganization } from './workspace-selector-resolution'
import type { CurrentIssueLink } from './worktree-current-issue'
import { linearError } from './linear-access-errors'
import { readOptionalIncludes } from './issue-context-sections'

export async function readLinearIssueContext(
  request: LinearIssueRequest,
  resolveCurrent: (context?: LinearCurrentIssueContextHints) => Promise<CurrentIssueLink>,
  signal?: AbortSignal
): Promise<LinearIssueContextResult> {
  signal?.throwIfAborted()
  if (request.workspaceId === 'all') {
    throw linearError('linear_invalid_workspace', '--workspace all is not valid for issue reads.', {
      nextSteps: ['Pass a concrete Linear workspace id or omit --workspace.']
    })
  }

  const parsed = request.input ? parseLinearIssueReference(request.input) : null
  if (request.input && !parsed) {
    throw linearError(
      'linear_issue_required',
      'Pass a Linear issue identifier, issue URL, or issue id.',
      {
        nextSteps: [
          'Use a Linear identifier like ENG-123, a https://linear.app/... issue URL, or the issue UUID (`id`) from list or search results.'
        ]
      }
    )
  }

  const currentLink = parsed
    ? null
    : request.current
      ? await resolveCurrent(request.context)
      : await missingIssueInput()
  const identifier = parsed?.identifier ?? currentLink?.identifier
  if (!identifier) {
    throw linearError('linear_issue_required', 'Pass an issue id or use --current.')
  }

  const organizationUrlKey = parsed?.organizationUrlKey ?? currentLink?.organizationUrlKey
  const resolved = await resolveIssue(
    identifier,
    {
      workspaceId: request.workspaceId ?? currentLink?.workspaceId ?? undefined,
      organizationUrlKey
    },
    signal
  )
  assertResolvedIssueMatchesOrganization({ organizationUrlKey }, resolved.issue, resolved.workspace)
  return buildIssueContextResult(resolved, request, currentLink)
}

// Why: list/search output returns the issue UUID as `id`, and Linear's issue(id:) accepts it directly.
function parseLinearIssueReference(input: string): ParsedLinearIssueInput | null {
  const trimmed = input.trim()
  return isLinearUuid(trimmed)
    ? { identifier: trimmed.toLowerCase() }
    : parseLinearIssueInput(input)
}

async function missingIssueInput(): Promise<CurrentIssueLink> {
  throw linearError('linear_issue_required', 'Pass an issue id or use --current.', {
    nextSteps: ['Run `orca linear issue ENG-123` or retry from a linked worktree with --current.']
  })
}

async function buildIssueContextResult(
  resolved: ResolvedIssue,
  request: LinearIssueRequest,
  currentLink: CurrentIssueLink | null
): Promise<LinearIssueContextResult> {
  const includeErrors: LinearIssueContextResult['meta']['includeErrors'] = []
  const sections: LinearIssueContextResult['meta']['sections'] = {}
  const result: LinearIssueContextResult = {
    issue: resolved.issue,
    meta: {
      requested: {
        id: request.input,
        current: request.current === true,
        workspaceId: request.workspaceId,
        include: request.include,
        depth: request.depth
      },
      resolved: {
        id: resolved.issue.id,
        identifier: resolved.issue.identifier,
        workspaceId: resolved.workspace.id,
        workspaceName: resolved.workspace.organizationName,
        ...(currentLink?.worktreeId ? { worktreeId: currentLink.worktreeId } : {}),
        ...(currentLink?.worktreePath ? { worktreePath: currentLink.worktreePath } : {})
      },
      partial: false,
      includeErrors,
      sections
    }
  }

  await readOptionalIncludes(resolved, request, result, includeErrors, sections)
  result.inlineMedia = collectInlineMedia(result)
  result.meta.partial = includeErrors.length > 0
  return result
}

export function collectInlineMedia(
  result: LinearIssueContextResult
): LinearIssueContextResult['inlineMedia'] {
  const media = [
    ...extractLinearInlineMedia(result.issue.description, 'description'),
    ...(result.comments ?? []).flatMap(
      // Pre-extracted media includes images beyond truncation; retain fallback for callers without it.
      (comment) =>
        comment.inlineMedia ?? extractLinearInlineMedia(comment.body, 'comment', comment.id)
    ),
    ...(result.children ?? []).flatMap((child) => collectChildInlineMedia(child))
  ]
  return media.length > 0 ? media : undefined
}

function collectChildInlineMedia(
  child: LinearIssueChildNode
): NonNullable<LinearIssueContextResult['inlineMedia']> {
  return [
    ...extractLinearInlineMedia(child.description, 'child-description', child.id),
    ...(child.children ?? []).flatMap((nested) => collectChildInlineMedia(nested))
  ]
}
