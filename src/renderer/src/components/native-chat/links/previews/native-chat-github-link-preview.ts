import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { readLocalRuntimeCapabilities } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { peekRuntimeEnvironmentCapability } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { GITHUB_IDLE_PREVIEW_CAPABILITY as IDLE_PREVIEW } from '../../../../../../shared/source-control/runtime/source-control-runtime-capabilities'
import { lookupGitHubWorkItemByOwnerRepoForSource } from '@/lib/work-items/github/github-work-item-source-lookup'
import { useAppStore } from '@/store/index'
import type { GitHubIssueOrPRLink } from '../../../../../../shared/github/repositories/links'
import type { GitHubWorkItem } from '../../../../../../shared/github/work-items/work-item-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { githubRepoIdentityKey } from '../../../../../../shared/github/repositories/repository-identity-key'
import { buildTaskSourceContextFromRepo } from '../../../../../../shared/work-items/task-source-context'
import {
  parseHostAuthorityKey,
  type HostAuthorityKey
} from '../../../../../../shared/execution-host/host-authority'
import { createHoverPreviewCache } from './native-chat-hover-preview-cache'
import {
  createGitHubPreviewRouteStore,
  type GitHubPreviewRouteStore
} from './native-chat-github-route-store'
import {
  findGitHubPreviewRouteRepo,
  githubPreviewRepoAuthorityKey,
  githubPreviewRepoIdentity,
  githubPreviewRouteCandidates,
  readGitHubPreviewRouteRepo
} from './native-chat-github-route-repo'

const previews = createHoverPreviewCache<GitHubWorkItem>({ freshMs: 60_000, maxEntries: 200 })
type PreviewRequest = GitHubIssueOrPRLink & { prefetch?: AbortSignal }
const PREFETCH_MISS = new Error('GitHub prefetch unavailable')
const RESTARTED = Symbol('restarted')

export const subscribeGitHubLinkPreview = previews.subscribe
export const readGitHubLinkPreviewByKey = previews.read

/** Repo ids repeat across hosts, and each host answers with its own GitHub account. */
export function githubLinkPreviewKey(repo: Repo, link: GitHubIssueOrPRLink): string {
  return `${githubPreviewRepoIdentity(repo)}:${githubRepoIdentityKey(link.slug)}#${link.number}:${link.type}`
}

type PreviewReadOptions = { background?: boolean }

async function lookup(
  repo: Repo,
  link: PreviewRequest,
  type: 'issue' | 'pr',
  options: PreviewReadOptions,
  accepts?: () => boolean
): Promise<GitHubWorkItem | null> {
  return lookupGitHubWorkItemByOwnerRepoForSource({
    repoPath: repo.path,
    repoId: repo.id,
    sourceContext: buildTaskSourceContextFromRepo({
      provider: 'github',
      projectId: repo.id,
      repo
    }),
    owner: link.slug.owner,
    repo: link.slug.repo,
    host: link.slug.host,
    number: link.number,
    type,
    preview: true,
    speculative: link.prefetch,
    accepts,
    ...(options.background ? { rpcOptions: { background: true } } : {})
  })
}

async function fetchPreview(
  repo: Repo,
  link: PreviewRequest,
  options: PreviewReadOptions,
  accepts?: () => boolean
): Promise<GitHubWorkItem | null> {
  const request = lookup(repo, link, link.type, options, accepts)
  const item = await (link.prefetch ? request.catch(() => null) : request)
  if (link.prefetch && !item) {
    throw PREFETCH_MISS
  }
  // Hosts without the preview lookup answer null for a PR asked for as an issue (bare #N links).
  return item || link.type !== 'issue' ? item : lookup(repo, link, 'pr', options, accepts)
}

/** Lets a reopened card paint its last answer without a loading frame. */
export function readCachedGitHubLinkPreview(
  repo: Repo,
  link: GitHubIssueOrPRLink
): GitHubWorkItem | null {
  return previews.read(githubLinkPreviewKey(repo, link))
}

export function loadGitHubLinkPreview(
  repo: Repo,
  link: PreviewRequest,
  options: PreviewReadOptions = {}
): Promise<GitHubWorkItem | null> {
  const authority = githubPreviewRepoAuthorityKey(repo)
  if (!authority) {
    return Promise.resolve(null)
  }
  const identity = githubPreviewRepoIdentity(repo)
  const read = (repos: readonly Repo[]) =>
    repos.find((row) => githubPreviewRepoIdentity(row) === identity) ?? null
  return loadPreviewFromCatalog(
    authority,
    link,
    async (repos) => read(repos),
    read,
    undefined,
    options
  )
}

/** Asks again even while the last answer is fresh: the pull request may have just changed. */
export function reloadGitHubLinkPreview(
  repo: Repo,
  link: GitHubIssueOrPRLink,
  options: PreviewReadOptions = {}
): Promise<GitHubWorkItem | null> {
  previews.expire(githubLinkPreviewKey(repo, link))
  return loadGitHubLinkPreview(repo, link, options)
}

/** The same selected route identity names synchronous reads, requests and cache commits. */
export function routedGitHubLinkPreviewKey(
  routeAuthority: HostAuthorityKey,
  link: GitHubIssueOrPRLink,
  route: readonly Repo[] | Repo | null = useAppStore.getState().repos
): string {
  const repo =
    route === null
      ? null
      : 'id' in route
        ? route
        : readGitHubPreviewRouteRepo(route, routeAuthority, link)
  return repo
    ? githubLinkPreviewKey(repo, link)
    : `${routeAuthority}:unrouted:${githubRepoIdentityKey(link.slug)}#${link.number}:${link.type}`
}

export async function loadRoutedGitHubLinkPreview(
  routeAuthority: HostAuthorityKey,
  link: PreviewRequest,
  route?: GitHubPreviewRouteStore
): Promise<GitHubWorkItem | null> {
  const snapshot = route?.repos === useAppStore.getState().repos ? route : undefined
  // Keep routing current until a pending request settles, including after its card unmounts.
  const stop = snapshot?.retain()
  try {
    return await loadPreviewFromCatalog(
      routeAuthority,
      link,
      (repos) =>
        snapshot?.repos === repos
          ? snapshot.find()
          : route?.routing === 'known'
            ? createGitHubPreviewRouteStore(repos, routeAuthority, link, route.routing).find()
            : findGitHubPreviewRouteRepo(repos, routeAuthority, link),
      (repos) =>
        snapshot?.repos === repos
          ? snapshot.read()
          : readGitHubPreviewRouteRepo(repos, routeAuthority, link),
      snapshot?.identities
    )
  } finally {
    stop?.()
  }
}

async function loadPreviewFromCatalog(
  routeAuthority: HostAuthorityKey,
  link: PreviewRequest,
  select: (repos: readonly Repo[]) => Promise<Repo | null>,
  read: (repos: readonly Repo[]) => Repo | null,
  capturedIdentities?: ReadonlySet<string>,
  options: PreviewReadOptions = {}
): Promise<GitHubWorkItem | null> {
  const repos = useAppStore.getState().repos
  if (link.prefetch) {
    const endpoint = parseHostAuthorityKey(routeAuthority)?.endpoint
    const supported =
      endpoint?.kind === 'environment'
        ? peekRuntimeEnvironmentCapability(endpoint.environmentId, IDLE_PREVIEW)
        : endpoint &&
          !isWebClientLocation() &&
          readLocalRuntimeCapabilities().includes(IDLE_PREVIEW)
    if (!supported || link.prefetch.aborted) {
      return null
    }
  }
  const captured =
    capturedIdentities ??
    new Set(githubPreviewRouteCandidates(repos, routeAuthority).map(githubPreviewRepoIdentity))
  const retired = new Set<string>()
  // The selected binding, once known; a request under it that was retired and is current again
  // starts over right away instead of waiting on, or failing with, the retired request.
  let selected: string | null = null
  let restart = (): void => {}
  const restarted = new Promise<typeof RESTARTED>((resolve) => {
    restart = () => resolve(RESTARTED)
  })
  const restored = (): boolean => {
    const current = selected && retired.has(selected) && read(useAppStore.getState().repos)
    return !!current && githubPreviewRepoIdentity(current) === selected
  }
  const stop = useAppStore.subscribe((state, previous) => {
    if (state.repos === previous.repos) {
      return
    }
    const live = new Set(
      githubPreviewRouteCandidates(state.repos, routeAuthority).map(githubPreviewRepoIdentity)
    )
    // Restoring a retired binding cannot revive its old request.
    for (const identity of captured) {
      if (!live.has(identity)) {
        retired.add(identity)
      }
    }
    if (restored()) {
      restart()
    }
  })
  try {
    const repo = await select(repos)
    if (!repo || link.prefetch?.aborted) {
      return null
    }
    const identity = githubPreviewRepoIdentity(repo)
    selected = identity
    const accepts = () => {
      const currentRepos = useAppStore.getState().repos
      const currentRepo = read(currentRepos)
      return (
        captured.has(identity) &&
        !retired.has(identity) &&
        currentRepo !== null &&
        githubPreviewRepoIdentity(currentRepo) === identity
      )
    }
    if (accepts()) {
      const load = () =>
        previews.load(
          githubLinkPreviewKey(repo, link),
          () => fetchPreview(repo, link, options, accepts),
          accepts
        )
      const request = load().catch((error: unknown) => {
        if (error !== PREFETCH_MISS) {
          throw error
        }
        return !link.prefetch && accepts() ? load() : null
      })
      const item = await Promise.race([request, restarted])
      if (item !== RESTARTED && accepts()) {
        return item
      }
    }
  } catch (error) {
    if (!restored()) {
      throw error
    }
  } finally {
    stop()
  }
  // The card keeps its key across a binding that changed and came back, so nothing else asks again.
  return restored()
    ? loadPreviewFromCatalog(routeAuthority, link, select, read, undefined, options)
    : null
}
