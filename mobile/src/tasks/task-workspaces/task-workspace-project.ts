import { isUnresolvedSshHostAlias } from '#shared/git/remotes/git-remote-host-alias'
import { checkoutScope, matchesGitLabProject } from '#shared/work-items/task-repository-scope'
import { hostRepoId } from '../repositories/twin-repo-ids'
import { getRepoRoutingConnectionId } from '#shared/execution-host/execution-host'
import { githubRepoIdentityKey } from '#shared/github/repositories/repository-identity-key'
import { isGitHubOwnerSlug } from '#shared/github/repositories/owner-slug'
import { gitHubOriginSource } from '../repositories/hosted-repo-selection'
import type { TaskProviderIdentity } from '#shared/work-items/task-provider-identity'
import { matchesGitHubWorkItemTarget } from '#shared/github/work-items/work-item-target'
import { buildGitHubRepoUrl, type RepoSlug } from '#shared/github/repositories/links'
import type {
  GitHubRepoSources,
  IssueSourcePreference
} from '../mobile-tasks-provider-detail-types'
import {
  getGitRemoteProviderIdentity,
  isRepoKeyedProjectId
} from '#shared/project/host-setup/project-host-setup-projection'
import { getTaskRepoProjectKey, type TaskRepo } from '#shared/work-items/task-repo-selection'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import { getWorkspaceAttachmentUrlScope } from '#shared/workspace-attachments/workspace-attachment-normalization'

export const urlScope = (url: string): string =>
  getWorkspaceAttachmentUrlScope({ provider: 'github', type: 'issue', number: 0, url })

export type SourceRepo = TaskRepo & { issueSourcePreference?: IssueSourcePreference }

type TaskSourceKind = 'pr' | 'issue' | 'gitlab'

// A source identity names a GitHub repository, but does not establish a web protocol.
export function gitHubIssueRepository(identity?: TaskProviderIdentity | null) {
  return identity?.provider === 'github' && isGitHubSlug(identity)
    ? `${identity.host ?? 'github.com'}/${identity.owner}/${identity.repo}`.toLowerCase()
    : undefined
}

function isGitHubSlug(slug: RepoSlug): boolean {
  return (
    isGitHubOwnerSlug(slug?.owner) &&
    typeof slug.repo === 'string' &&
    /^[A-Za-z0-9._-]+$/.test(slug.repo) &&
    slug.repo !== '.' &&
    slug.repo !== '..' &&
    (slug.host === undefined ||
      (typeof slug.host === 'string' && /^[a-zA-Z0-9._:[\]-]+$/.test(slug.host)))
  )
}

// Older list snapshots can retain a fork after this registration switches to upstream.
function matchesCurrentGitHubSource(
  repo: SourceRepo,
  source: RepoSlug,
  sources: GitHubRepoSources,
  origin: boolean
): boolean {
  const expected = !origin && (sources.upstreamCandidate ?? sources.originCandidate)
  if (
    expected &&
    (!isGitHubSlug(expected) || githubRepoIdentityKey(source) !== githubRepoIdentityKey(expected))
  ) {
    return false
  }
  const remote = repo.gitRemoteIdentity
  if (origin && remote?.remoteName === 'upstream') {
    return true
  }
  const current = remote && checkoutScope(remote, 'github')?.toLowerCase()
  return !!current && buildGitHubRepoUrl(source)?.toLowerCase() === `https://${current}`
}

// A list can already be using upstream while the checkout still advertises origin.
export function listedGitHubIssueRepository(
  repo: SourceRepo | undefined,
  sources: GitHubRepoSources | undefined,
  item: Extract<TaskItem, { provider: 'github' }>
) {
  if (
    !repo ||
    !sources ||
    repo.issueSourcePreference === 'origin' ||
    repo.gitRemoteIdentity?.remoteName !== 'origin'
  ) {
    return
  }
  const { issues, upstreamCandidate } = sources
  const origin = gitHubOriginSource(sources)
  if (
    !origin ||
    !isGitHubSlug(origin) ||
    !matchesCurrentGitHubSource(repo, origin, sources, true) ||
    !upstreamCandidate ||
    !isGitHubSlug(upstreamCandidate) ||
    !issues ||
    !isGitHubSlug(issues) ||
    githubRepoIdentityKey(upstreamCandidate) !== githubRepoIdentityKey(issues)
  ) {
    return
  }
  const scope = buildGitHubRepoUrl(issues)?.slice('https://'.length).toLowerCase()
  return scope && matchesProject(scope, '', repo.gitRemoteIdentity, item) ? scope : undefined
}

function numberScope(
  repo: SourceRepo,
  kind: TaskSourceKind,
  sources?: GitHubRepoSources
): string | undefined {
  const remote = repo.gitRemoteIdentity
  const origin = repo.issueSourcePreference === 'origin'
  const selected = kind === 'pr' ? sources?.prs : sources?.issues
  const active = origin && sources ? gitHubOriginSource(sources) : selected
  if (
    (sources !== undefined && !active) ||
    (!active &&
      origin &&
      remote?.remoteName !== 'origin' &&
      (kind === 'gitlab' || remote?.remoteName === 'upstream' || getRepoRoutingConnectionId(repo)))
  ) {
    return
  }
  // Fork-parent metadata can name a different project from the checkout's actual remote.
  const source = active ?? (kind === 'gitlab' ? null : getGitRemoteProviderIdentity(repo))
  if (source) {
    if (
      !isGitHubSlug(source) ||
      (sources && !matchesCurrentGitHubSource(repo, source, sources, origin))
    ) {
      return
    }
    return buildGitHubRepoUrl(source)?.slice('https://'.length)
  }
  // With custom names glab prefers "gitlab" while project identity picks alphabetically.
  if (
    !remote ||
    (kind === 'gitlab' && !['upstream', 'origin', 'gitlab'].includes(remote.remoteName))
  ) {
    return
  }
  return checkoutScope(remote, kind === 'gitlab' ? 'gitlab' : 'github')
}

function remoteWebScheme(remote: TaskRepo['gitRemoteIdentity']): string | undefined {
  return /^https?:/i.exec(remote?.webOrigin ?? remote?.remoteUrl ?? '')?.[0].toLowerCase()
}

// A custom SSH port can select a different forge on the same host.
function sourceEndpoint(
  remote: TaskRepo['gitRemoteIdentity'],
  scope: string,
  scheme?: string
): string | null {
  if (!remote || scheme) {
    return scheme === 'http:' ? '\0http:' : ''
  }
  const host = scope.slice(0, scope.indexOf('/'))
  if (!host.startsWith('[') && isUnresolvedSshHostAlias(host)) {
    return null
  }
  if (!/^(?:git\+)?ssh:\/\//i.test(remote.remoteUrl)) {
    return ''
  }
  try {
    const { port } = new URL(remote.remoteUrl)
    return !port ||
      port === '22' ||
      (port === '443' && (host === 'github.com' || host === 'gitlab.com'))
      ? ''
      : `\0ssh:${port}`
  } catch {
    return null
  }
}

type HostedItem = Extract<TaskItem, { provider: 'github' | 'gitlab' }>

function storedWebScope(url: string | null | undefined): string | undefined {
  return url
    ?.toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/$/, '')
}

function gitLabPath({ namespace, project }: Extract<TaskProviderIdentity, { provider: 'gitlab' }>) {
  return namespace && project && `${namespace}/${project}`.toLowerCase()
}

export function matchesGitLabMount(
  identity: TaskProviderIdentity | null | undefined,
  project: string,
  page: string
): boolean {
  if (identity?.provider !== 'gitlab') {
    return false
  }
  const path = gitLabPath(identity)
  const stored = identity.webUrl?.toLowerCase()
  // Desktop Tasks builds an HTTPS identity even when the actual link uses HTTP.
  if (stored !== page && (!path || stored !== page.replace(/^http:/, 'https:'))) {
    return false
  }
  return (identity.projectId?.toLowerCase() ?? path) === project && (!path || path === project)
}

function matchesSavedProject(
  scope: string,
  web: string,
  ssh: boolean,
  item: TaskProviderIdentity
): boolean {
  if (item.provider === 'github') {
    return (
      (!web || web === scope) &&
      isGitHubSlug(item) &&
      buildGitHubRepoUrl(item)?.toLowerCase() === `https://${scope}`
    )
  }
  if (item.provider !== 'gitlab' || (item.webUrl != null && typeof item.webUrl !== 'string')) {
    return false
  }
  const stored = storedWebScope(item.webUrl)
  const project = gitLabPath(item)
  if (web && web !== (stored ?? scope)) {
    return false
  }
  if (!project) {
    return stored === scope
  }
  const origin = scope.slice(0, scope.indexOf('/'))
  const namespace = `${origin}/${project}`
  if (!stored || origin === 'gitlab.com') {
    return scope === namespace && (!stored || stored === scope)
  }
  // HTTP includes the installation prefix. The saved namespace and SSH clone omit it.
  return (
    stored.startsWith(`${origin}/`) &&
    stored.endsWith(`/${project}`) &&
    scope === (ssh ? namespace : stored)
  )
}

function matchesWebScheme(scheme: string | undefined, url: string, saved?: string | null): boolean {
  if (scheme && url && !url.startsWith(scheme)) {
    return false
  }
  return !scheme || !saved || (typeof saved === 'string' && saved.toLowerCase().startsWith(scheme))
}

function matchesProject(
  scope: string,
  web: string,
  remote: TaskRepo['gitRemoteIdentity'],
  item?: HostedItem | TaskProviderIdentity | null
): boolean {
  const ssh = !!remote && !/^https?:/i.test(remote.remoteUrl)
  // A saved attachment can predate a change of the selected fork.
  if (item && !('source' in item)) {
    return matchesSavedProject(scope, web, ssh, item)
  }
  if (item?.provider === 'gitlab' && item.source.projectRef != null) {
    return matchesGitLabProject(scope, web, ssh, item.source.projectRef)
  }
  if (item?.provider === 'github') {
    const github = item.source
    if (
      (github.prRepo != null && !isGitHubSlug(github.prRepo)) ||
      (github.apiHost != null && typeof github.apiHost !== 'string')
    ) {
      return false
    }
    if (!web && github.apiHost && github.apiHost.trim().toLowerCase() !== scope.split('/')[0]) {
      return false
    }
    if (!web && github.prRepo) {
      return buildGitHubRepoUrl(github.prRepo)?.toLowerCase() === `https://${scope}`
    }
    if (web && (github.prRepo || github.apiHost)) {
      const [host, owner, repo, extra] = scope.split('/')
      return (
        !!host &&
        !!owner &&
        !!repo &&
        !extra &&
        matchesGitHubWorkItemTarget(github, {
          repository: { host, owner, repo },
          type: github.type,
          number: github.number
        })
      )
    }
  }
  return !web || scope === web
}

type ProjectEntry = {
  key: string
  alternateKey?: string
  nested: boolean
  project: string
  scope: string
  scheme?: string
  remote: TaskRepo['gitRemoteIdentity']
}

function gitLabProjectKeys(
  { key, scope, remote, nested }: ProjectEntry,
  web: string,
  item?: HostedItem | TaskProviderIdentity | null
) {
  const identity = item?.provider === 'gitlab' && !('source' in item) ? item : undefined
  const httpKey = nested ? `${key}\0http` : undefined
  const ref = item?.provider === 'gitlab' && 'source' in item ? item.source.projectRef : null
  const http = remote && /^https?:/i.test(remote.remoteUrl)
  // Only HTTP clone paths include the installation prefix. The API path omits it.
  if (http && httpKey) {
    const path = ref?.path.toLowerCase() ?? (identity && gitLabPath(identity))
    if (!path) {
      return { key: httpKey }
    }
    if (path !== scope.slice(scope.indexOf('/') + 1)) {
      return { key: `${httpKey}\0${path}`, httpKey }
    }
  }
  const prefix =
    ref?.subfolder && `${scope.split('/')[0]}/${ref.subfolder}/${ref.path}`.toLowerCase()
  const site = web || storedWebScope(identity?.webUrl) || prefix || ((http || ref) && scope)
  const alternateKey = site ? `${key}\0${site}` : undefined
  return { key, alternateKey, httpKey: http || web === scope ? httpKey : undefined }
}

function gitHubProjectKeys(repo: SourceRepo, key: string) {
  // When upstream is primary, the checkout does not tell us whether the cached origin is current.
  const registered = `repo\0${hostRepoId(repo.id)}\0${key}`
  return repo.issueSourcePreference === 'origin' &&
    repo.gitRemoteIdentity?.remoteName === 'upstream'
    ? { key: registered }
    : { key, alternateKey: registered }
}

function projectEntry(
  repo: SourceRepo,
  kind: TaskSourceKind,
  sources?: GitHubRepoSources
): ProjectEntry | null {
  const project = getTaskRepoProjectKey(repo)
  const scope = numberScope(repo, kind, sources)?.toLowerCase()
  const remote = repo.gitRemoteIdentity
  const scheme = remoteWebScheme(remote)
  const endpoint = scope && sourceEndpoint(remote, scope, scheme)
  if (!project || isRepoKeyedProjectId(project) || !scope || endpoint === null) {
    return null
  }
  const key = `project\0${project}\0${scope}${endpoint}`
  return {
    nested: kind === 'gitlab' && !scope.startsWith('gitlab.com/') && scope.split('/').length > 3,
    ...(kind === 'gitlab' ? { key } : gitHubProjectKeys(repo, key)),
    project,
    scope,
    scheme,
    remote
  }
}

/** The link is http: and the checkout names no web protocol to compare it with. */
function withHttpKeys(entry: ProjectEntry): ProjectEntry {
  return {
    ...entry,
    key: `${entry.key}\0http:`,
    alternateKey: entry.alternateKey && `${entry.alternateKey}\0http:`
  }
}

export function taskWorkspaceProjectLookup(
  reposById?: ReadonlyMap<string, SourceRepo>,
  githubRepoSources?: Readonly<Record<string, GitHubRepoSources>>
) {
  // Two forks can share an upstream while using different issue numbers.
  const projects = new Map<string, ProjectEntry | null>()
  const projectOf = (id: string, kind: TaskSourceKind): ProjectEntry | null => {
    const cacheKey = `${kind}\0${id}`
    let entry = projects.get(cacheKey)
    if (entry === undefined) {
      const repo = reposById?.get(id)
      const sources = kind === 'gitlab' ? undefined : githubRepoSources?.[id]
      entry = repo ? projectEntry(repo, kind, sources) : null
      projects.set(cacheKey, entry)
    }
    return entry
  }
  return (
    id: string,
    provider: 'github' | 'gitlab',
    type: 'pr' | 'issue' | 'mr',
    url: string | null,
    item?: HostedItem | TaskProviderIdentity | null,
    savedProjectId?: string,
    owner?: string
  ): { key: string; alternateKey?: string; httpKey?: string } | undefined => {
    if (!reposById || url === null) {
      return
    }
    const kind = provider === 'gitlab' ? 'gitlab' : type === 'pr' ? 'pr' : 'issue'
    const entry = projectOf(id, kind)
    const web = url.replace(/^https?:\/\//, '')
    const saved = item?.provider === 'gitlab' && !('source' in item) ? item.webUrl : undefined
    if (
      !entry ||
      (savedProjectId != null && entry.project !== savedProjectId) ||
      !matchesWebScheme(entry.scheme, url, saved) ||
      (owner ? owner !== entry.scope : !matchesProject(entry.scope, web, entry.remote, item))
    ) {
      return
    }
    const project =
      !entry.scheme && /^http:/i.test(url || saved || '') ? withHttpKeys(entry) : entry
    return provider === 'gitlab' ? gitLabProjectKeys(project, web, item) : project
  }
}
