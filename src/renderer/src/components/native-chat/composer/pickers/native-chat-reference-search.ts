import { useAppStore } from '@/store'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { getGitHubSourceRuntimeHost } from '@/lib/work-items/github/github-source-runtime-context'
import { lookupGitHubWorkItemPreviewForSource } from '@/lib/work-items/github/github-work-item-source-lookup'
import { getTaskPageRepoSourceContext } from '@/lib/work-items/task-repo-source-context'
import {
  getGitHubSourceTarget,
  getGitHubWorkItemRequestContext,
  listGitHubWorkItemsForRepo
} from '@/store/github/work-items/work-item-routing'
import { isGitHubAuthenticationError } from '../../../../../../shared/github/api/api-availability'
import { githubRepoIdentityKey } from '../../../../../../shared/github/repositories/repository-identity-key'
import { matchesGitHubWorkItemTarget } from '../../../../../../shared/github/work-items/work-item-target'
import type {
  GitHubWorkItem,
  ListWorkItemsResult
} from '../../../../../../shared/github/work-items/work-item-types'
import { isGitHubWorkItemsSshRemoteRequiredError } from '../../../../../../shared/github/work-items/work-item-ssh-error'
import {
  isRecoverableRemoteRuntimeConnectionError,
  toRemoteRuntimeClientErrorLike
} from '../../../../../../shared/remote-runtime/remote-runtime-client-error-classification'
import type { Repo } from '../../../../../../shared/repository/repo-types'

export type ReferenceItem = Omit<GitHubWorkItem, 'repoId'>
type SearchPage = ListWorkItemsResult<ReferenceItem>
type SearchStatus = 'ready' | 'empty' | 'no-repo' | 'error' | 'auth' | 'unreachable'
export type ReferenceSearchResult = { items: ReferenceItem[]; status: SearchStatus }

function failureStatus(error: unknown): SearchStatus {
  if (isGitHubWorkItemsSshRemoteRequiredError(error)) {
    return 'no-repo'
  }
  const detail = toRemoteRuntimeClientErrorLike(error)
  if (isRecoverableRemoteRuntimeConnectionError(detail)) {
    return 'unreachable'
  }
  if (isGitHubAuthenticationError(detail.message)) {
    return 'auth'
  }
  return 'error'
}

async function findExactNumber(
  page: SearchPage,
  items: ReferenceItem[],
  repo: Repo,
  number: number,
  accepts: () => boolean
): Promise<ReferenceSearchResult> {
  const matches = items.filter((row) => row.number === number)
  const { issues, prs } = page.sources
  const sameRepo = issues && prs && githubRepoIdentityKey(issues) === githubRepoIdentityKey(prs)
  const sourceContext = getTaskPageRepoSourceContext(repo, 'github')
  // A number is unique within one repository. Split issue/PR sources can each have that number.
  const lookups = (['issue', 'pr'] as const).map(async (type) => {
    const source = type === 'issue' ? issues : prs
    const error = type === 'issue' ? page.errors?.issues : page.errors?.prs
    if (
      !source ||
      error ||
      (type === 'pr' && sameRepo && !page.errors?.issues) ||
      matches.some((item) => sameRepo || item.type === type)
    ) {
      return null
    }
    const includePr = type === 'issue' && sameRepo && !page.errors?.prs
    const remoteNumberLookup =
      includePr && (getGitHubSourceRuntimeHost(sourceContext) || isWebClientLocation())
    const item = await lookupGitHubWorkItemPreviewForSource({
      ...source,
      repoId: repo.id,
      repoPath: repo.path,
      sourceContext,
      number,
      type: remoteNumberLookup ? undefined : type,
      accepts
    })
    return item && (item.type === type || includePr) ? item : null
  })
  let failure: SearchStatus | undefined
  for (const result of await Promise.allSettled(lookups)) {
    if (result.status === 'rejected') {
      failure = failureStatus(result.reason)
    } else if (result.value) {
      matches.push(result.value)
    }
  }
  const sourceFailure = page.errors?.issues ?? page.errors?.prs
  return {
    items: matches,
    status: sourceFailure
      ? failureStatus(sourceFailure)
      : (failure ?? (matches.length ? 'ready' : 'empty'))
  }
}

export async function searchNativeChatReferences(
  repo: Repo,
  text: string,
  signal: AbortSignal
): Promise<ReferenceSearchResult | undefined> {
  const state = useAppStore.getState()
  const sources = state.githubSourceCollections
  const source = getTaskPageRepoSourceContext(repo, 'github')
  const context = getGitHubWorkItemRequestContext(
    state,
    getGitHubSourceTarget(state, repo, source),
    repo.id,
    repo.path,
    source
  )
  const query = text.trim()
  const number = /^\d+$/.test(query) ? Number(query) : null
  if (number !== null && (!Number.isSafeInteger(number) || number < 1)) {
    return { items: [], status: 'empty' }
  }
  // Both task-query and GitHub accept qualifiers; user-entered title text stays inside one phrase.
  const title = query.replaceAll('"', '').replaceAll('\\', '').trim()
  if (!title && query) {
    return { items: [], status: 'empty' }
  }
  const search = number !== null ? String(number) : title ? `"${title}" in:title` : 'is:open'

  return sources.readCurrent<ReferenceSearchResult>(
    [repo],
    async () => {
      const attempt = sources.capture(repo, source)
      const accepts = () => !signal.aborted && sources.current(attempt)
      if (!accepts()) {
        return undefined
      }
      try {
        const page = await listGitHubWorkItemsForRepo(context, { limit: 20, query: search })
        if (!accepts() || !sources.accept(attempt, page, search, true)) {
          return undefined
        }
        if (!page.sources.issues && !page.sources.prs) {
          const failure = page.errors?.issues ?? page.errors?.prs
          return { items: [], status: failure ? failureStatus(failure) : 'no-repo' }
        }
        // A result must belong to its configured source, including on forks and Enterprise hosts.
        const items = page.items.filter((item) => {
          const repository = item.type === 'pr' ? page.sources.prs : page.sources.issues
          return (
            repository &&
            matchesGitHubWorkItemTarget(item, { repository, type: item.type, number: item.number })
          )
        })
        if (number !== null) {
          const result = await findExactNumber(page, items, repo, number, accepts)
          return accepts() ? result : undefined
        }
        const failure = page.errors?.issues ?? page.errors?.prs
        return {
          items,
          status: failure ? failureStatus(failure) : items.length ? 'ready' : 'empty'
        }
      } catch (error) {
        return accepts() ? { items: [], status: failureStatus(error) } : undefined
      }
    },
    signal
  )
}
