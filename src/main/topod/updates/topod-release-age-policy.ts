import { isPerfPrereleaseAppVersion } from '../../../shared/app-lifecycle/identity/app-version'
import { MAIN_RELEASE_REPO, normalizeTagToVersion } from '../../../shared/updater/release-channel'
import {
  compareVersions,
  isPrereleaseVersion,
  isValidVersion
} from '../../updater/releases/updater-fallback'
import { resolveTopodReleaseBaseUrl } from './topod-release-source'

const RELEASE_AGE_FETCH_TIMEOUT_MS = 8_000
const RELEASE_LIST_PAGE_SIZE = 50
const GITHUB_API_HEADERS = { Accept: 'application/vnd.github+json', 'User-Agent': 'Topo' }

export type TopodUpdatePolicyFetch = (input: string, init?: RequestInit) => Promise<Response>

export type DatedTopodRelease = { version: string; publishedAtMs: number }

function parsePublishedAtMs(body: unknown): number | null {
  if (
    typeof body !== 'object' ||
    body === null ||
    ('draft' in body && body.draft === true) ||
    !('published_at' in body) ||
    typeof body.published_at !== 'string'
  ) {
    return null
  }
  const ms = Date.parse(body.published_at)
  return Number.isFinite(ms) ? ms : null
}

async function fetchGithubJson(
  path: string,
  fetchFn: TopodUpdatePolicyFetch,
  signal?: AbortSignal
): Promise<unknown> {
  try {
    const base = resolveTopodReleaseBaseUrl().fixtureOrigin ?? 'https://api.github.com'
    const timeout = AbortSignal.timeout(RELEASE_AGE_FETCH_TIMEOUT_MS)
    const response = await fetchFn(`${base}${path}`, {
      headers: GITHUB_API_HEADERS,
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout
    })
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined)
      return null
    }
    return await response.json()
  } catch {
    return null
  }
}

export async function fetchTopodReleasePublishedAtMs(
  tag: string,
  fetchFn: TopodUpdatePolicyFetch,
  signal?: AbortSignal
): Promise<number | null> {
  return parsePublishedAtMs(
    await fetchGithubJson(
      `/repos/${MAIN_RELEASE_REPO}/releases/tags/${encodeURIComponent(tag)}`,
      fetchFn,
      signal
    )
  )
}

export async function fetchQualifyingTopodReleases(
  includePrerelease: boolean,
  fetchFn: TopodUpdatePolicyFetch,
  signal?: AbortSignal
): Promise<DatedTopodRelease[] | null> {
  const body = await fetchGithubJson(
    `/repos/${MAIN_RELEASE_REPO}/releases?per_page=${RELEASE_LIST_PAGE_SIZE}`,
    fetchFn,
    signal
  )
  if (!Array.isArray(body)) {
    return null
  }
  const releases: DatedTopodRelease[] = []
  for (const item of body) {
    const publishedAtMs = parsePublishedAtMs(item)
    if (publishedAtMs === null || typeof item.tag_name !== 'string') {
      continue
    }
    const version = normalizeTagToVersion(item.tag_name.trim())
    if (
      !isValidVersion(version) ||
      isPerfPrereleaseAppVersion(version) ||
      (!includePrerelease && isPrereleaseVersion(version))
    ) {
      continue
    }
    releases.push({ version, publishedAtMs })
  }
  return releases
}

/** Matches desktop's minimumVersion delay bypass: allow the lowest release >= minimum when none has aged out. */
export function isLowestMinimumReleaseExemption(
  releases: readonly DatedTopodRelease[],
  appVersion: string,
  minimumVersion: string,
  normalized: string,
  cutoffMs: number
): boolean {
  const qualifying = releases.filter(
    (entry) =>
      compareVersions(entry.version, minimumVersion) >= 0 &&
      compareVersions(entry.version, appVersion) > 0
  )
  if (qualifying.length === 0 || qualifying.some((entry) => entry.publishedAtMs <= cutoffMs)) {
    return false
  }
  const lowest = qualifying.reduce((min, entry) =>
    compareVersions(entry.version, min.version) < 0 ? entry : min
  )
  return compareVersions(lowest.version, normalized) === 0
}
