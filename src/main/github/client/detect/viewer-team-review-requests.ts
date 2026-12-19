import { requestsViewerTeam } from '../../../../shared/github/pull-requests/lanes/pull-request-lane'
import type { GitHubRepositoryIdentity as OwnerRepo } from '../../../../shared/github/repositories/repository-identity'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { runCoalescedProbe, type CoalescedProbes } from '../../../git/remotes/coalesced-probe'
import { noteRepositoryRateLimitSpend, repositoryRateLimitGuard } from '../../api/rate-limit'
import { githubHostExecOptions } from '../../repositories/github-repository-host'
import { readViewerLogin } from '../fetch/authenticated-viewer'
import type { GhExecOptions } from './../github-exec-scope'
import type { MainWorkItem } from './../map/work-item-field-coercion'
import { githubAccountReadScope } from './github-account-read-scope'

type ViewerTeams = { login: string; teams: string[] }

const VIEWER_TEAMS_CACHE_TTL_MS = 10 * 60 * 1000
const VIEWER_TEAMS_UNKNOWN_CACHE_TTL_MS = 5 * 60 * 1000
const VIEWER_TEAMS_CACHE_MAX_ENTRIES = 64

const viewerTeamsCache = new Map<string, { value: ViewerTeams | null; expiresAt: number }>()
const viewerTeamsReads: CoalescedProbes<ViewerTeams | null> = new Map()

function hasTeamRequest(item: MainWorkItem): boolean {
  return (
    item.type === 'pr' &&
    (item.state === 'open' || item.state === 'draft') &&
    Boolean(item.reviewTeamRequests?.length)
  )
}

function cacheViewerTeams(key: string, value: ViewerTeams | null, now: number): void {
  for (const [entryKey, entry] of viewerTeamsCache) {
    if (entry.expiresAt <= now) {
      viewerTeamsCache.delete(entryKey)
    }
  }
  viewerTeamsCache.delete(key)
  viewerTeamsCache.set(key, {
    value,
    expiresAt: now + (value ? VIEWER_TEAMS_CACHE_TTL_MS : VIEWER_TEAMS_UNKNOWN_CACHE_TTL_MS)
  })
  while (viewerTeamsCache.size > VIEWER_TEAMS_CACHE_MAX_ENTRIES) {
    const oldestKey = viewerTeamsCache.keys().next().value
    if (oldestKey === undefined) {
      break
    }
    viewerTeamsCache.delete(oldestKey)
  }
}

async function readViewerTeams(
  ownerRepo: OwnerRepo,
  ghOptions: GhExecOptions
): Promise<ViewerTeams | null> {
  const { signal: _signal, ...options } = { ...ghOptions, ...githubHostExecOptions(ownerRepo) }
  const key = JSON.stringify(['viewer-teams', githubAccountReadScope(options)])
  const now = Date.now()
  const cached = viewerTeamsCache.get(key)
  if (cached && cached.expiresAt > now) {
    return cached.value
  }
  // A blocked bucket is not an answer; read again once it resets.
  if (repositoryRateLimitGuard(ownerRepo, 'core', options).blocked) {
    return null
  }
  return runCoalescedProbe(viewerTeamsReads, key, async (ownsKey) => {
    noteRepositoryRateLimitSpend(ownerRepo, 'core', 2, options)
    let value: ViewerTeams | null = null
    try {
      // Needs read:org (or repo); without it, team requests keep today's lanes.
      const [login, teams] = await Promise.all([
        readViewerLogin(options),
        ghExecFileAsync(
          [
            'api',
            '--cache',
            '1h',
            '--paginate',
            'user/teams',
            '--jq',
            '.[] | .organization.login + "/" + .slug'
          ],
          options
        )
      ])
      value = login
        ? {
            login,
            teams: teams.stdout
              .split('\n')
              .map((line) => line.trim())
              .filter(Boolean)
          }
        : null
    } catch {
      value = null
    }
    if (ownsKey()) {
      cacheViewerTeams(key, value, Date.now())
    }
    return value
  })
}

/** Marks someone else's open or draft PRs that request one of the viewer's teams, with one cached team read per account and host. */
export async function hydrateWorkItemViewerTeamReviewRequests(
  items: MainWorkItem[],
  ownerRepo: OwnerRepo | null,
  ghOptions: GhExecOptions
): Promise<MainWorkItem[]> {
  if (!ownerRepo || !items.some(hasTeamRequest)) {
    return items
  }
  const viewer = await readViewerTeams(ownerRepo, ghOptions)
  if (!viewer || viewer.teams.length === 0) {
    return items
  }
  const login = viewer.login.toLowerCase()
  return items.map((item) =>
    hasTeamRequest(item) &&
    item.author?.trim().toLowerCase() !== login &&
    requestsViewerTeam(item.reviewTeamRequests, viewer.teams)
      ? { ...item, viewerTeamReviewRequested: true }
      : item
  )
}
