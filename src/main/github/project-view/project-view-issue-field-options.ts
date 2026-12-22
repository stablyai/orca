import type { GetProjectViewTableArgs } from '../../../shared/github/projects/project-request-types'
import type { GitHubProjectViewError } from '../../../shared/github/projects/project-result-types'
import type {
  GitHubProjectField,
  GitHubProjectView
} from '../../../shared/github/projects/project-types'
import { githubProjectHost } from '../../../shared/github/projects/project-identity'
import {
  getProjectViewCacheEntry,
  getUnsupportedItemFields,
  ownerScopeKey,
  rememberProjectViewCacheEntry
} from './project-view-cache'
import { projectGhExecOptions } from './project-host-execution'
import { runGraphql } from './project-graphql'

type IssueFieldOptions = NonNullable<
  Extract<GitHubProjectField, { kind: 'single-select' }>['issueFieldOptions']
>
type IssueFieldOptionsByFieldId = ReadonlyMap<string, IssueFieldOptions>

type RawLinkedProjectField = {
  id?: string
  issueField?: {
    options?: { id?: string; priority?: number | null }[]
  } | null
} | null

const ISSUE_FIELD_OPTIONS_TTL_MS = 5 * 60_000
// The table waits for this optional ordering lookup, so it gives up early and never retries.
const ISSUE_FIELD_OPTIONS_TIMEOUT_MS = 3_000
const issueFieldOptionsCache = new Map<
  string,
  { fetchedAt: number; options: Promise<IssueFieldOptionsByFieldId> }
>()

// GitHub returns [] for ProjectV2SingleSelectField.options on issue-field columns (e.g. Priority).
function optionlessSingleSelectIds(view: GitHubProjectView): string[] {
  const ids = [
    ...view.fields,
    ...view.groupByFields,
    ...(view.verticalGroupByFields ?? []),
    ...view.sortByFields.map((sort) => sort.field)
  ].flatMap((field) =>
    field.kind === 'single-select' && field.options.length === 0 ? [field.id] : []
  )
  return [...new Set(ids)].sort()
}

export function parseIssueFieldOptions(
  nodes: readonly RawLinkedProjectField[]
): IssueFieldOptionsByFieldId {
  const byFieldId = new Map<string, IssueFieldOptions>()
  for (const node of nodes) {
    if (typeof node?.id !== 'string' || !node.issueField?.options) {
      continue
    }
    const options = node.issueField.options
      .flatMap(({ id, priority }) =>
        typeof id === 'string' ? [{ id, rank: priority ?? Number.MAX_SAFE_INTEGER }] : []
      )
      .sort((a, b) => a.rank - b.rank)
      .map(({ id }) => ({ id }))
    byFieldId.set(node.id, options)
  }
  return byFieldId
}

// Retry on the next load; other failures (e.g. GHES without the link) stay cached for the TTL.
function isRetryable(error: GitHubProjectViewError): boolean {
  return (
    error.type === 'network_error' ||
    error.type === 'rate_limited' ||
    error.type === 'auth_required' ||
    error.type === 'scope_missing' ||
    // A timed-out lookup stays cached; retrying it would hold back every load while GitHub hangs.
    (error.reason === 'request_failed' && !error.detail?.includes('timed out'))
  )
}

// Separate from the view-config query so a failure on GitHub's issue-field surface can't break the view.
async function fetchIssueFieldOptions(
  fieldIds: string[],
  host: string | undefined
): Promise<IssueFieldOptionsByFieldId | null> {
  const query = `
    query($ids:[ID!]!) {
      nodes(ids:$ids) {
        ... on ProjectV2SingleSelectField {
          id
          issueField { ... on IssueFieldSingleSelect { options { id priority } } }
        }
      }
    }
  `
  const res = await runGraphql<{ nodes?: RawLinkedProjectField[] }>(
    query,
    { ids: fieldIds },
    {
      ...projectGhExecOptions(host),
      timeout: ISSUE_FIELD_OPTIONS_TIMEOUT_MS,
      retryTransient: false
    }
  )
  if (res.ok) {
    return parseIssueFieldOptions(res.data.nodes ?? [])
  }
  return isRetryable(res.error) ? null : new Map()
}

/** One shared request per field set and TTL; never rejects. */
export async function getIssueFieldOptions(
  view: GitHubProjectView,
  args: Pick<GetProjectViewTableArgs, 'owner' | 'ownerType' | 'host'>
): Promise<IssueFieldOptionsByFieldId> {
  const fieldIds = optionlessSingleSelectIds(view)
  const ownerScope = ownerScopeKey(args.owner, args.ownerType, args.host)
  if (fieldIds.length === 0 || getUnsupportedItemFields(ownerScope).has('issueFields')) {
    return new Map()
  }
  const key = [githubProjectHost(args.host), ...fieldIds].join('\u0000')
  const cached = getProjectViewCacheEntry(issueFieldOptionsCache, key)
  if (cached && Date.now() - cached.fetchedAt < ISSUE_FIELD_OPTIONS_TTL_MS) {
    return cached.options
  }
  const options = fetchIssueFieldOptions(fieldIds, args.host)
    .catch(() => null)
    .then((byFieldId) => {
      if (!byFieldId && issueFieldOptionsCache.get(key)?.options === options) {
        issueFieldOptionsCache.delete(key)
      }
      return byFieldId ?? new Map()
    })
  rememberProjectViewCacheEntry(issueFieldOptionsCache, key, { fetchedAt: Date.now(), options })
  return options
}

export function fillIssueFieldOptions(
  view: GitHubProjectView,
  byFieldId: IssueFieldOptionsByFieldId
): GitHubProjectView {
  if (byFieldId.size === 0) {
    return view
  }
  const fill = (field: GitHubProjectField): GitHubProjectField => {
    const issueFieldOptions = byFieldId.get(field.id)
    return field.kind === 'single-select' && issueFieldOptions
      ? { ...field, issueFieldOptions }
      : field
  }
  return {
    ...view,
    fields: view.fields.map(fill),
    groupByFields: view.groupByFields.map(fill),
    sortByFields: view.sortByFields.map((sort) => ({ ...sort, field: fill(sort.field) })),
    ...(view.verticalGroupByFields
      ? { verticalGroupByFields: view.verticalGroupByFields.map(fill) }
      : {})
  }
}
