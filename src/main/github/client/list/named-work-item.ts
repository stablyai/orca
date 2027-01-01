import {
  parseGitHubIssueOrPRLink,
  parseGitHubIssueOrPRNumber
} from '#shared/github/repositories/links'
import type { GitHubRepositoryIdentity as OwnerRepo } from '#shared/github/repositories/repository-identity'
import { serializeTaskQuery, type ParsedTaskQuery } from '#shared/work-items/task-query'
import { fetchIssueWorkItem, fetchPullRequestWorkItem } from '../fetch/work-item-fetch'
import { sameOwnerRepo } from '../github-exec-scope'
import type { MainWorkItem } from '../map/work-item-field-coercion'
import type { listIssueWorkItemPage } from './work-item-issue-page'

/** The number in a search that is only `12`, `#12` or a link, apart from a type or a state. */
function namedNumber(query: ParsedTaskQuery, ownerRepo: OwnerRepo): number | null {
  const text = query.freeText
  if (serializeTaskQuery({ ...query, scope: 'all', state: null }) !== text) {
    return null
  }
  const link = parseGitHubIssueOrPRLink(text)
  return link && !sameOwnerRepo(link.slug, ownerRepo) ? null : parseGitHubIssueOrPRNumber(text)
}

function matchesTypedState(state: MainWorkItem['state'], typed: ParsedTaskQuery['state']): boolean {
  return (
    typed === null || typed === 'all' || typed === state || (typed === 'open' && state === 'draft')
  )
}

/** Adds the named item to a search's first page: newest-first order buries it under its mentions. */
export async function withNamedWorkItem(
  kind: 'issue' | 'pr',
  args: Parameters<typeof listIssueWorkItemPage>[0],
  listed: Promise<MainWorkItem[]>
): Promise<MainWorkItem[]> {
  const { repoPath, ownerRepo, connectionId, localGitOptions, runRest } = args
  const number = args.page === 1 ? namedNumber(args.query, ownerRepo) : null
  if (number === null) {
    return listed
  }
  const read = () =>
    kind === 'issue'
      ? fetchIssueWorkItem(repoPath, ownerRepo, number, connectionId, localGitOptions)
      : fetchPullRequestWorkItem(repoPath, ownerRepo, number, connectionId, localGitOptions, {
          includeChecksSummary: false,
          omitMergeSettings: true,
          skipRestFallback: true
        })
  // A failed lookup is usually a number nobody used yet; an outage fails the list too.
  const lookup = (runRest ? runRest(read) : read()).catch(() => null)
  const [rows, item] = await Promise.all([listed, lookup])
  return item && matchesTypedState(item.state, args.query.state)
    ? [{ ...item, namedBySearch: true }, ...rows.filter((row) => row.number !== number)]
    : rows
}
