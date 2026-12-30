import type { ListAccessibleProjectsArgs } from '#shared/github/projects/project-request-types'
import type {
  GitHubProjectViewError,
  ListAccessibleProjectsResult
} from '#shared/github/projects/project-result-types'
import type { GitHubProjectSummary } from '#shared/github/projects/project-types'
import { githubProjectHost } from '#shared/github/projects/project-identity'
import { isPlainRecord } from '#shared/validation/plain-record'
import { noteRepositoryRateLimitSpend } from '../api/rate-limit'
import { projectGhExecOptions, type ProjectGhExecOptions } from './project-host-execution'
import { runGraphql, type GraphqlVars } from './project-graphql'
import { driftError, projectAuthErrorMessage } from './project-error-classification'
import { rememberOwnerType } from './project-view-cache'

// Bound organization discovery to avoid 504s/quota drain; overflow projects remain accessible by URL.
const DISCOVERY_PROJECTS_PER_OWNER = 40
const DISCOVERY_MAX_ORGS = 20
const DISCOVERY_ORG_PAGE_SIZE = 20
const DISCOVERY_PROJECTS_PER_ORG = 20

type RawViewerDiscovery = {
  viewer?: {
    login?: string
    url?: string
    projectsV2?: {
      pageInfo?: { hasNextPage?: boolean; endCursor?: string | null }
      nodes?: ({
        id?: string
        number?: number
        title?: string
        url?: string
        owner?: { __typename?: string; login?: string }
      } | null)[]
    }
    organizations?: {
      pageInfo?: { hasNextPage?: boolean; endCursor?: string | null }
      nodes?: ({
        login?: string
        projectsV2?: {
          pageInfo?: { hasNextPage?: boolean; endCursor?: string | null }
          nodes?: ({ id?: string; number?: number; title?: string; url?: string } | null)[]
        } | null
      } | null)[]
    }
  }
}

type RawViewer = NonNullable<RawViewerDiscovery['viewer']>
type ViewerProjectNode = NonNullable<NonNullable<RawViewer['projectsV2']>['nodes']>[number]
type RawOrganizations = NonNullable<RawViewer['organizations']>

type DiscoveryFailure = { owner: string; message: string }
type DiscoveryTarget = { pinnedHost: string | undefined; host: string; exec: ProjectGhExecOptions }
type ViewerDiscovery = {
  ok: true
  login: string | null
  /** Where later calls go: an unpinned call only learns its host from the first page. */
  target: DiscoveryTarget
  projects: GitHubProjectSummary[]
}

export async function listAccessibleProjects(
  args?: ListAccessibleProjectsArgs
): Promise<ListAccessibleProjectsResult> {
  // Viewer discovery failure is fatal; organization failures can preserve partial results.
  const viewer = await discoverViewerProjects(args?.host?.trim())
  if (!viewer.ok) {
    return viewer
  }
  const organizations = await discoverOrganizationProjects(viewer.target)
  if (viewer.login) {
    rememberOwnerType(viewer.login, 'user', viewer.target.host)
  }
  return {
    ok: true,
    projects: [...viewer.projects, ...organizations.projects],
    ...(organizations.failure ? { partialFailures: [organizations.failure] } : {})
  }
}

async function discoverViewerProjects(
  pinnedHost: string | undefined
): Promise<ViewerDiscovery | { ok: false; error: GitHubProjectViewError }> {
  // Unpinned, gh picks its own default host (GH_HOST, its only login, else github.com); viewer.url names it.
  let exec: ProjectGhExecOptions = pinnedHost
    ? projectGhExecOptions(pinnedHost)
    : { unpinnedDefaultHost: true }
  let host = githubProjectHost(pinnedHost)
  let login: string | null = null
  let cursor: string | null = null
  const projects: GitHubProjectSummary[] = []
  do {
    const vars: GraphqlVars = cursor ? { after: cursor } : {}
    const res = await runGraphql<RawViewerDiscovery>(viewerProjectsQuery(cursor), vars, exec)
    if (!res.ok) {
      return { ok: false, error: discoveryError(res.error, pinnedHost) }
    }
    const viewer = res.data.viewer
    if (!viewer) {
      return { ok: false, error: driftError('viewer missing') }
    }
    if (login === null) {
      login = viewer.login ?? null
      if (!pinnedHost) {
        host = URL.parse(viewer.url ?? '')?.host || host
        // Account for page 1 now that viewer.url named the host, and scope later pages to it.
        noteRepositoryRateLimitSpend({ host }, 'graphql')
        exec = { unpinnedDefaultHost: true, quotaHost: host }
      }
    }
    for (const node of viewer.projectsV2?.nodes ?? []) {
      const project = viewerProjectSummary(node, login, host)
      if (project && projects.length < DISCOVERY_PROJECTS_PER_OWNER) {
        projects.push(project)
      }
    }
    cursor = nextPageCursor(viewer.projectsV2?.pageInfo)
  } while (cursor !== null && projects.length < DISCOVERY_PROJECTS_PER_OWNER)
  return { ok: true, login, target: { pinnedHost, host, exec }, projects }
}

// Skip per-org continuation, the dominant 504 cost; overflow projects can be pasted by URL.
async function discoverOrganizationProjects({
  pinnedHost,
  host,
  exec
}: DiscoveryTarget): Promise<{ projects: GitHubProjectSummary[]; failure?: DiscoveryFailure }> {
  const projects: GitHubProjectSummary[] = []
  let failure: DiscoveryFailure | undefined
  let cursor: string | null = null
  let orgsSeen = 0
  do {
    const vars: GraphqlVars = cursor ? { orgAfter: cursor } : {}
    const res = await runGraphql<RawViewerDiscovery>(organizationsQuery(cursor), vars, exec)
    if (!res.ok) {
      // The '*' owner marks the organization-list failure for the partial-results banner.
      failure ??= { owner: '*', message: discoveryError(res.error, pinnedHost).message }
    }
    const page = res.ok ? res.data.viewer?.organizations : parsePartialOrganizations(res.raw.stdout)
    if (!page) {
      break
    }
    const orgs = (page.nodes ?? []).slice(0, DISCOVERY_MAX_ORGS - orgsSeen)
    orgsSeen += orgs.length
    for (const org of orgs) {
      if (isPlainRecord(org) && typeof org.login === 'string') {
        // Cache for paste/resolve even when the nested projects query was empty or partially failed.
        rememberOwnerType(org.login, 'organization', host)
        projects.push(...organizationProjects(org.login, org.projectsV2?.nodes, host))
      }
    }
    const next = nextPageCursor(page.pageInfo)
    // A repeated cursor would fetch the same page forever.
    cursor = next === cursor ? null : next
    // Unlike above, an empty cursor ends this list.
  } while (cursor && orgsSeen < DISCOVERY_MAX_ORGS)
  return { projects, failure }
}

function nextPageCursor(
  pageInfo: { hasNextPage?: boolean; endCursor?: string | null } | undefined
): string | null {
  return pageInfo?.hasNextPage === true && typeof pageInfo.endCursor === 'string'
    ? pageInfo.endCursor
    : null
}

function viewerProjectSummary(
  node: ViewerProjectNode,
  viewerLogin: string | null,
  host: string
): GitHubProjectSummary | null {
  if (!node || typeof node.id !== 'string' || typeof node.number !== 'number') {
    return null
  }
  return {
    id: node.id,
    host,
    owner: node.owner?.login ?? viewerLogin ?? '',
    ownerType: node.owner?.__typename === 'Organization' ? 'organization' : 'user',
    number: node.number,
    title: node.title ?? '',
    url: node.url ?? '',
    source: 'viewer'
  }
}

// Nodes can come from a partly failed response, so every field is checked.
function organizationProjects(login: string, nodes: unknown, host: string): GitHubProjectSummary[] {
  const projects: GitHubProjectSummary[] = []
  for (const node of Array.isArray(nodes) ? nodes : []) {
    if (!isPlainRecord(node) || typeof node.id !== 'string' || typeof node.number !== 'number') {
      continue
    }
    projects.push({
      id: node.id,
      host,
      owner: login,
      ownerType: 'organization',
      number: node.number,
      title: typeof node.title === 'string' ? node.title : '',
      url: typeof node.url === 'string' ? node.url : '',
      source: `org:${login}`
    })
  }
  return projects.slice(0, DISCOVERY_PROJECTS_PER_OWNER)
}

function viewerProjectsQuery(cursor: string | null): string {
  return `
      query${cursor ? '($after:String!)' : ''} {
        viewer {
          login url
          projectsV2(first:${DISCOVERY_PROJECTS_PER_ORG}${cursor ? ', after: $after' : ''}) {
            pageInfo { hasNextPage endCursor }
            nodes {
              id number title url
              owner { __typename ... on Organization { login } ... on User { login } }
            }
          }
        }
      }
    `
}

function organizationsQuery(cursor: string | null): string {
  return `
      query${cursor ? '($orgAfter:String!)' : ''} {
        viewer {
          organizations(first:${DISCOVERY_ORG_PAGE_SIZE}${cursor ? ', after: $orgAfter' : ''}) {
            pageInfo { hasNextPage endCursor }
            nodes {
              login
              projectsV2(first:${DISCOVERY_PROJECTS_PER_ORG}) {
                pageInfo { hasNextPage endCursor }
                nodes { id number title url }
              }
            }
          }
        }
      }
    `
}

// Unpinned calls are classified as github.com, but gh used its own default host; drop the hostname.
function discoveryError(
  error: GitHubProjectViewError,
  pinnedHost: string | undefined
): GitHubProjectViewError {
  if (pinnedHost) {
    return error
  }
  return error.type === 'auth_required' || error.type === 'scope_missing'
    ? { type: error.type, message: projectAuthErrorMessage(error.type, undefined) }
    : error
}

function parsePartialOrganizations(stdout: string): RawOrganizations | null {
  try {
    const parsed: { data?: RawViewerDiscovery } = JSON.parse(stdout)
    const orgs = parsed?.data?.viewer?.organizations
    return isPlainRecord(orgs) && Array.isArray(orgs.nodes) ? orgs : null
  } catch {
    return null
  }
}
