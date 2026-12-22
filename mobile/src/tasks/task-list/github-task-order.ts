import { sortWorkItemsByRecency } from '../../../../src/shared/work-items/work-item-order'
import {
  CROSS_REPO_DISPLAY_LIMIT,
  PER_REPO_FETCH_LIMIT,
  getTaskPagePerRepoLimit
} from '../../../../src/shared/work-items/work-item-pagination'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'

/** Rows one page asks each repo for. */
export const githubRowsPerRepo = (repoCount: number): number =>
  getTaskPagePerRepoLimit(repoCount, PER_REPO_FETCH_LIMIT, CROSS_REPO_DISPLAY_LIMIT)

export type GitHubTaskItem = Extract<TaskItem, { provider: 'github' }>

const repoOf = (item: GitHubTaskItem) => item.source.repoId
const createdAt = (item: GitHubTaskItem) => Date.parse(item.source.createdAt ?? '')

// Rows opened in the same second still have an order: the list's own, by number.
const listOrder = (a: GitHubTaskItem, b: GitHubTaskItem): number =>
  createdAt(b) - createdAt(a) || b.source.number - a.source.number

const newestFirst = (items: readonly GitHubTaskItem[]) =>
  sortWorkItemsByRecency(items, (item) => item.source)

function byRepo(items: readonly GitHubTaskItem[]): Map<string, GitHubTaskItem[]> {
  const repos = new Map<string, GitHubTaskItem[]>()
  for (const item of items) {
    const rows = repos.get(repoOf(item))
    if (rows) {
      rows.push(item)
    } else {
      repos.set(repoOf(item), [item])
    }
  }
  return repos
}

/**
 * GitHub's rows, newest created first, as each repo's pages arrive. A page holds some rows of every
 * repo, so a quiet repo's can reach months back while a busy one's stop at yesterday. Rows past the
 * point any repo with more to load has reached are held, so the next page only ever adds below.
 */
export function orderGitHubTasks(
  items: readonly GitHubTaskItem[],
  loading: {
    lastPage: readonly GitHubTaskItem[]
    perRepoLimit: number
    /** Another page can still be asked for. */
    more: boolean
    /** Null for one list; else each repo's place among the repo sections. */
    compareRepos: ((a: GitHubTaskItem, b: GitHubTaskItem) => number) | null
  }
): GitHubTaskItem[] {
  // A repo whose last page came back full may have more.
  const unfinished = loading.more
    ? [...byRepo(loading.lastPage)].filter(([, rows]) => rows.length >= loading.perRepoLimit)
    : []
  if (loading.compareRepos) {
    const compare = loading.compareRepos
    const sections = [...byRepo(items).values()]
      .map(newestFirst)
      .sort((a, b) => compare(a[0]!, b[0]!))
    const open = new Set(unfinished.map(([repo]) => repo))
    const next = sections.findIndex((rows) => open.has(repoOf(rows[0]!)))
    return (next === -1 ? sections : sections.slice(0, next + 1)).flat()
  }
  if (byRepo(items).size > 1 && items.some((item) => Number.isNaN(createdAt(item)))) {
    // An older host sends no dates to merge repos by, so its pages stay as they came.
    return [...items]
  }
  const ordered = newestFirst(items)
  if (unfinished.length === 0) {
    return ordered
  }
  // The first of those repos' last rows: the next page can add anything after it.
  const [reached] = unfinished.map(([, rows]) => rows.toSorted(listOrder).at(-1)!).sort(listOrder)
  return Number.isNaN(createdAt(reached!))
    ? ordered
    : ordered.filter((item) => listOrder(item, reached!) <= 0)
}

/** A re-read first page over the rows already loaded: what left the list goes, later pages stay. */
export function refreshGitHubTasks(
  loaded: readonly GitHubTaskItem[],
  firstPage: readonly GitHubTaskItem[],
  perRepoLimit: number
): GitHubTaskItem[] {
  const read = new Set(firstPage.map((item) => item.key))
  // Within a repo numbers follow creation, so a row the page should have held but didn't has left.
  // A page that isn't full is all the repo has.
  const lastRead = new Map(
    [...byRepo(firstPage)]
      .filter(([, rows]) => rows.length >= perRepoLimit)
      .map(([repo, rows]) => [repo, Math.min(...rows.map((item) => item.source.number))])
  )
  return [
    ...firstPage,
    ...loaded.filter(
      (item) => !read.has(item.key) && item.source.number < (lastRead.get(repoOf(item)) ?? 0)
    )
  ]
}
