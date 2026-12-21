import type {
  GitHubProjectField,
  GitHubProjectOwnerType,
  GitHubProjectSingleSelectOption,
  GitHubProjectView
} from '../../../shared/github/projects/project-types'
import {
  getProjectViewCacheEntry,
  ownerScopeKey,
  rememberProjectViewCacheEntry
} from './project-view-cache'
import { ownerQueryRoot } from './project-view-config'
import { projectGhExecOptions } from './project-host-execution'
import { runGraphql } from './project-graphql'

export type IssueFieldOptionsByName = ReadonlyMap<string, GitHubProjectSingleSelectOption[]>

type RawIssueFieldOption = { id?: string; name?: string; color?: string; priority?: number | null }
type RawIssueFieldsOwner = {
  issueFields?: {
    nodes?: ({ __typename?: string; name?: string; options?: RawIssueFieldOption[] } | null)[]
  } | null
} | null
type IssueFieldsResponse = Record<string, RawIssueFieldsOwner>

const ISSUE_FIELD_OPTIONS_TTL_MS = 5 * 60_000
const issueFieldOptionsByOwner = new Map<
  string,
  { fetchedAt: number; options: Promise<IssueFieldOptionsByName> }
>()

// GitHub returns [] for ProjectV2SingleSelectField.options on issue-field columns (e.g. Priority).
export function viewHasOptionlessSingleSelect(view: GitHubProjectView): boolean {
  return [
    ...view.fields,
    ...view.groupByFields,
    ...(view.verticalGroupByFields ?? []),
    ...view.sortByFields.map((sort) => sort.field)
  ].some((field) => field.kind === 'single-select' && field.options.length === 0)
}

export function parseIssueFieldOptions(owner: RawIssueFieldsOwner): IssueFieldOptionsByName {
  const byName = new Map<string, GitHubProjectSingleSelectOption[]>()
  for (const node of owner?.issueFields?.nodes ?? []) {
    if (node?.__typename !== 'IssueFieldSingleSelect' || typeof node.name !== 'string') {
      continue
    }
    const options = (node.options ?? [])
      .flatMap(({ id, name, color, priority }) =>
        typeof id === 'string' && typeof name === 'string'
          ? [
              {
                option: { id, name, color: color ?? '' },
                rank: priority ?? Number.MAX_SAFE_INTEGER
              }
            ]
          : []
      )
      .sort((a, b) => a.rank - b.rank)
      .map(({ option }) => option)
    byName.set(node.name, options)
  }
  return byName
}

// Separate from the view-config query so a failure on GitHub's issue-field surface can't break the view.
async function fetchIssueFieldOptions(
  owner: string,
  ownerType: GitHubProjectOwnerType,
  host: string | undefined
): Promise<IssueFieldOptionsByName | null> {
  const root = ownerQueryRoot(ownerType)
  const query = `
    query($owner:String!) {
      ${root}(login:$owner) {
        issueFields(first:100) {
          nodes {
            __typename
            ... on IssueFieldSingleSelect { name options { id name color priority } }
          }
        }
      }
    }
  `
  const res = await runGraphql<IssueFieldsResponse>(query, { owner }, projectGhExecOptions(host))
  if (res.ok) {
    return parseIssueFieldOptions(res.data[root] ?? null)
  }
  // Transient failures retry next load; hosts without issue fields (GHES) or access keep view order.
  const transient =
    res.error.type === 'network_error' ||
    res.error.type === 'rate_limited' ||
    res.error.reason === 'request_failed'
  return transient ? null : new Map()
}

/** One shared request per owner and TTL; never rejects. */
export function getIssueFieldOptions(
  owner: string,
  ownerType: GitHubProjectOwnerType,
  host: string | undefined
): Promise<IssueFieldOptionsByName> {
  const key = ownerScopeKey(owner, ownerType, host)
  const cached = getProjectViewCacheEntry(issueFieldOptionsByOwner, key)
  if (cached && Date.now() - cached.fetchedAt < ISSUE_FIELD_OPTIONS_TTL_MS) {
    return cached.options
  }
  const options = fetchIssueFieldOptions(owner, ownerType, host)
    .catch(() => null)
    .then((byName) => {
      if (!byName && issueFieldOptionsByOwner.get(key)?.options === options) {
        issueFieldOptionsByOwner.delete(key)
      }
      return byName ?? new Map()
    })
  rememberProjectViewCacheEntry(issueFieldOptionsByOwner, key, { fetchedAt: Date.now(), options })
  return options
}

function withIssueFieldOptions(
  field: GitHubProjectField,
  byName: IssueFieldOptionsByName
): GitHubProjectField {
  if (field.kind !== 'single-select' || field.options.length > 0) {
    return field
  }
  const options = byName.get(field.name)
  return options ? { ...field, issueFieldOptions: options } : field
}

export function fillIssueFieldOptions(
  view: GitHubProjectView,
  byName: IssueFieldOptionsByName
): GitHubProjectView {
  if (byName.size === 0) {
    return view
  }
  const fill = (field: GitHubProjectField): GitHubProjectField =>
    withIssueFieldOptions(field, byName)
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
