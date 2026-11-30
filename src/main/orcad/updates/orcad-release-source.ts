import {
  compareAppVersions,
  isPrereleaseAppVersion
} from '../../../shared/app-lifecycle/identity/app-version'
import {
  ORCAD_TARBALL_SHA256SUMS_FILENAME,
  isSafeOrcadReleaseVersion,
  orcadTarballAssetName,
  type OrcadTarballArch
} from '../../../shared/remote-runtime/orcad-distribution/orcad-tarball-layout'
import type { MainHttpClient } from '../../network/http-client'

export const DEFAULT_ORCAD_RELEASES_BASE_URL = 'https://github.com/stablyai/orca/releases'
/** Test-only override for serving local release tarballs in automated/QA runs; never set in production. */
export const ORCAD_TEST_RELEASE_BASE_URL_ENV = 'ORCA_TEST_ORCAD_UPDATE_RELEASE_BASE_URL'
export const ORCAD_RELEASE_METADATA_TIMEOUT_MS = 15_000

const SHA256_LINE_RE = /^([a-f0-9]{64})\s+\*?(.+)$/iu
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])
const MAX_REDIRECT_HOPS = 10
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

export type OrcadReleaseCandidate = {
  tag: string
  version: string
  asset: string
  sha256: string
  archiveUrl: string
  sumsUrl: string
  allowLoopbackHttp: boolean
}

export type OrcadReleaseLookupResult =
  | { kind: 'available'; candidate: OrcadReleaseCandidate }
  | { kind: 'not-available' }
  | { kind: 'error'; message: string }

export function assertAllowedOrcadUpdateUrl(rawUrl: string, allowLoopbackHttp: boolean): URL {
  const parsed = new URL(rawUrl)
  if (parsed.protocol === 'https:') {
    return parsed
  }
  if (allowLoopbackHttp && parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(parsed.hostname)) {
    return parsed
  }
  throw new Error('Orca server update URL must use HTTPS (or loopback HTTP for tests).')
}

export function resolveOrcadReleasesBaseUrl(
  explicitOverride?: string,
  env: NodeJS.ProcessEnv = process.env
): { base: URL; allowLoopbackHttp: boolean } {
  const candidate = explicitOverride?.trim() || env[ORCAD_TEST_RELEASE_BASE_URL_ENV]?.trim()
  if (candidate) {
    const trimmed = candidate.replace(/\/+$/u, '')
    const base = assertAllowedOrcadUpdateUrl(trimmed, true)
    return { base, allowLoopbackHttp: base.protocol === 'http:' }
  }
  return { base: new URL(DEFAULT_ORCAD_RELEASES_BASE_URL), allowLoopbackHttp: false }
}

/** Validate every redirect hop stays on HTTPS (or loopback HTTP when the test override is active). */
export function createCheckedOrcadUpdateFetcher(
  baseFetcher: MainHttpClient['fetch'],
  allowLoopbackHttp: boolean
): MainHttpClient['fetch'] {
  return async (url, init) => {
    let currentUrl = assertAllowedOrcadUpdateUrl(url, allowLoopbackHttp).toString()
    let method = init?.method ?? 'GET'
    for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
      const response = await baseFetcher(currentUrl, { ...init, method, redirect: 'manual' })
      if (response.url) {
        assertAllowedOrcadUpdateUrl(response.url, allowLoopbackHttp)
      }
      if (!REDIRECT_STATUSES.has(response.status)) {
        return response
      }
      const location = response.headers.get('location')
      await response.body?.cancel().catch(() => undefined)
      if (!location) {
        throw new Error(`Redirect response (${response.status}) was missing a Location header.`)
      }
      if (hop === MAX_REDIRECT_HOPS) {
        throw new Error('Too many redirects while fetching Orca server release.')
      }
      const nextUrl = new URL(location, currentUrl)
      assertAllowedOrcadUpdateUrl(nextUrl.toString(), allowLoopbackHttp)
      currentUrl = nextUrl.toString()
      if (response.status === 303 && method !== 'HEAD') {
        method = 'GET'
      }
    }
    throw new Error('Too many redirects while fetching Orca server release.')
  }
}

/** Parse GNU sha256sum output and require an exact asset filename match with no conflicting entries. */
export function parseOrcadSha256Sums(content: string, asset: string): string | null {
  let matched: string | null = null
  for (const rawLine of content.split(/\r?\n/u)) {
    const line = rawLine.trim()
    if (!line) {
      continue
    }
    const parsed = SHA256_LINE_RE.exec(line)
    if (!parsed) {
      continue
    }
    const [, digest, filename] = parsed
    if (filename.trim() !== asset) {
      continue
    }
    const normalized = digest.toLowerCase()
    if (matched && matched !== normalized) {
      return null
    }
    matched = normalized
  }
  return matched
}

export async function fetchOrcadReleaseSha256(
  sumsUrl: string,
  asset: string,
  fetcher: MainHttpClient['fetch'],
  allowLoopbackHttp = false
): Promise<
  { kind: 'ok'; sha256: string } | { kind: 'missing' } | { kind: 'error'; message: string }
> {
  const checkedFetcher = createCheckedOrcadUpdateFetcher(fetcher, allowLoopbackHttp)
  const response = await checkedFetcher(sumsUrl, {
    cache: 'no-store',
    signal: AbortSignal.timeout(ORCAD_RELEASE_METADATA_TIMEOUT_MS)
  })
  if (response.status === 404) {
    await response.body?.cancel().catch(() => undefined)
    return { kind: 'missing' }
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    return {
      kind: 'error',
      message: `Could not fetch release checksums (HTTP ${response.status}).`
    }
  }
  const text = await response.text()
  const sha256 = parseOrcadSha256Sums(text, asset)
  if (!sha256) {
    return { kind: 'missing' }
  }
  return { kind: 'ok', sha256 }
}

export async function resolveLatestStableOrcadRelease(input: {
  arch: OrcadTarballArch
  currentVersion: string
  fetcher: MainHttpClient['fetch']
  releaseBaseUrl?: string
  env?: NodeJS.ProcessEnv
}): Promise<OrcadReleaseLookupResult> {
  const asset = orcadTarballAssetName('linux', input.arch)
  if (!asset) {
    return { kind: 'not-available' }
  }
  let base: URL
  let allowLoopbackHttp: boolean
  try {
    ;({ base, allowLoopbackHttp } = resolveOrcadReleasesBaseUrl(input.releaseBaseUrl, input.env))
  } catch (error) {
    return {
      kind: 'error',
      message: error instanceof Error ? error.message : String(error)
    }
  }
  const basePath = base.pathname.replace(/\/+$/u, '')
  const latestUrl = `${base.origin}${basePath}/latest`
  try {
    const response = await input.fetcher(latestUrl, {
      method: 'HEAD',
      redirect: 'manual',
      cache: 'no-store',
      signal: AbortSignal.timeout(ORCAD_RELEASE_METADATA_TIMEOUT_MS)
    })
    await response.body?.cancel().catch(() => undefined)
    const location = response.headers.get('location')
    if (response.status < 300 || response.status >= 400 || !location) {
      return {
        kind: 'error',
        message: `Could not resolve latest Orca release (HTTP ${response.status}).`
      }
    }
    const target = new URL(location, latestUrl)
    assertAllowedOrcadUpdateUrl(target.toString(), allowLoopbackHttp)
    const tagPrefix = `${basePath}/tag/`
    if (target.origin !== base.origin || !target.pathname.startsWith(tagPrefix)) {
      return {
        kind: 'error',
        message: 'Latest Orca release redirect pointed to an unexpected URL.'
      }
    }
    const rawTag = target.pathname.slice(tagPrefix.length)
    if (!rawTag || rawTag.includes('/')) {
      return {
        kind: 'error',
        message: 'Latest Orca release redirect did not include a release tag.'
      }
    }
    const tag = decodeURIComponent(rawTag)
    const version = tag.replace(/^v/iu, '')
    if (!isSafeOrcadReleaseVersion(version) || isPrereleaseAppVersion(version)) {
      return { kind: 'not-available' }
    }
    if (compareAppVersions(version, input.currentVersion) <= 0) {
      return { kind: 'not-available' }
    }
    const downloadBase = `${base.origin}${basePath}/download/${encodeURIComponent(tag)}`
    const sumsUrl = `${downloadBase}/${ORCAD_TARBALL_SHA256SUMS_FILENAME}`
    const archiveUrl = `${downloadBase}/${encodeURIComponent(asset)}`
    const sums = await fetchOrcadReleaseSha256(sumsUrl, asset, input.fetcher, allowLoopbackHttp)
    if (sums.kind === 'missing') {
      // Server tarballs publish right after the release tag; wait until the checksum manifest lands.
      return { kind: 'not-available' }
    }
    if (sums.kind === 'error') {
      return sums
    }
    return {
      kind: 'available',
      candidate: {
        tag,
        version,
        asset,
        sha256: sums.sha256,
        archiveUrl,
        sumsUrl,
        allowLoopbackHttp
      }
    }
  } catch (error) {
    return {
      kind: 'error',
      message: error instanceof Error ? error.message : String(error)
    }
  }
}
