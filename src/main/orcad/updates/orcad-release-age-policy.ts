import { isPerfPrereleaseAppVersion } from '#shared/app-lifecycle/identity/app-version'
import { MAIN_RELEASE_REPO, normalizeTagToVersion } from '#shared/updater/release-channel'
import {
  compareVersions,
  isPrereleaseVersion,
  isValidVersion
} from '../../updater/releases/updater-fallback'
import { resolveOrcadReleaseBaseUrl } from './orcad-release-source'

const RELEASE_AGE_FETCH_TIMEOUT_MS = 8_000
const RELEASE_LIST_PAGE_SIZE = 50
/** One page is about three weeks of releases; a delay can be up to 90 days. */
const AGED_RELEASE_PAGE_LIMIT = 6
const GITHUB_API_HEADERS = { Accept: 'application/vnd.github+json', 'User-Agent': 'Orca' }

export type OrcadUpdatePolicyFetch = (input: string, init?: RequestInit) => Promise<Response>

export type DatedOrcadRelease = { version: string; publishedAtMs: number }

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
  fetchFn: OrcadUpdatePolicyFetch,
  signal?: AbortSignal
): Promise<unknown> {
  try {
    const base = resolveOrcadReleaseBaseUrl().fixtureOrigin ?? 'https://api.github.com'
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

export async function fetchOrcadReleasePublishedAtMs(
  tag: string,
  fetchFn: OrcadUpdatePolicyFetch,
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

async function fetchQualifyingOrcadReleasesPage(
  includePrerelease: boolean,
  fetchFn: OrcadUpdatePolicyFetch,
  signal: AbortSignal | undefined,
  page: number
): Promise<{ releases: DatedOrcadRelease[]; rawCount: number } | null> {
  const body = await fetchGithubJson(
    `/repos/${MAIN_RELEASE_REPO}/releases?per_page=${RELEASE_LIST_PAGE_SIZE}${page > 1 ? `&page=${page}` : ''}`,
    fetchFn,
    signal
  )
  if (!Array.isArray(body)) {
    return null
  }
  const releases: DatedOrcadRelease[] = []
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
  return { releases, rawCount: body.length }
}

export async function fetchQualifyingOrcadReleases(
  includePrerelease: boolean,
  fetchFn: OrcadUpdatePolicyFetch,
  signal?: AbortSignal,
  page = 1
): Promise<DatedOrcadRelease[] | null> {
  return (
    (await fetchQualifyingOrcadReleasesPage(includePrerelease, fetchFn, signal, page))?.releases ??
    null
  )
}

/** The newest stable release that has been public for `delayMs`: null when none has, undefined when
 *  GitHub didn't say. Waiting for the newest of all to age would never end while releases keep coming. */
export async function fetchNewestAgedOrcadRelease(
  delayMs: number,
  fetchFn: OrcadUpdatePolicyFetch,
  signal?: AbortSignal
): Promise<string | null | undefined> {
  for (let page = 1; page <= AGED_RELEASE_PAGE_LIMIT; page += 1) {
    const pageResult = await fetchQualifyingOrcadReleasesPage(false, fetchFn, signal, page)
    if (pageResult === null) {
      return undefined
    }
    const aged = pageResult.releases.filter(
      (release) => Date.now() - release.publishedAtMs >= delayMs
    )
    if (aged.length > 0) {
      return aged.reduce((newest, release) =>
        compareVersions(release.version, newest.version) > 0 ? release : newest
      ).version
    }
    if (pageResult.rawCount === 0) {
      break
    }
  }
  return null
}

/** Matches desktop's minimumVersion delay bypass: allow the lowest release >= minimum when none has aged out. */
export function isLowestMinimumReleaseExemption(
  releases: readonly DatedOrcadRelease[],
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
