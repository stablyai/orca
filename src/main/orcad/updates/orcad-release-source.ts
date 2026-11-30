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

export type OrcadReleaseCandidate = {
  tag: string
  version: string
  asset: string
  sha256: string
  archiveUrl: string
  sumsUrl: string
}

export type OrcadReleaseLookupResult =
  | { kind: 'available'; candidate: OrcadReleaseCandidate }
  | { kind: 'not-available' }
  | { kind: 'error'; message: string }

function normalizeBaseUrl(rawUrl: string): URL {
  const trimmed = rawUrl.trim().replace(/\/+$/u, '')
  const parsed = new URL(trimmed)
  if (parsed.protocol === 'https:') {
    return parsed
  }
  if (parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(parsed.hostname)) {
    return parsed
  }
  throw new Error('Orca server update release URL must use HTTPS (or loopback HTTP for tests)')
}

export function resolveOrcadReleasesBaseUrl(
  explicitOverride?: string,
  env: NodeJS.ProcessEnv = process.env
): URL {
  const candidate = explicitOverride?.trim() || env[ORCAD_TEST_RELEASE_BASE_URL_ENV]?.trim()
  if (candidate) {
    return normalizeBaseUrl(candidate)
  }
  return new URL(DEFAULT_ORCAD_RELEASES_BASE_URL)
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
  fetcher: MainHttpClient['fetch']
): Promise<
  { kind: 'ok'; sha256: string } | { kind: 'missing' } | { kind: 'error'; message: string }
> {
  const response = await fetcher(sumsUrl, {
    redirect: 'follow',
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
  try {
    base = resolveOrcadReleasesBaseUrl(input.releaseBaseUrl, input.env)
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
    const sums = await fetchOrcadReleaseSha256(sumsUrl, asset, input.fetcher)
    if (sums.kind === 'missing') {
      // Server tarballs publish right after the release tag; wait until the checksum manifest lands.
      return { kind: 'not-available' }
    }
    if (sums.kind === 'error') {
      return sums
    }
    return {
      kind: 'available',
      candidate: { tag, version, asset, sha256: sums.sha256, archiveUrl, sumsUrl }
    }
  } catch (error) {
    return {
      kind: 'error',
      message: error instanceof Error ? error.message : String(error)
    }
  }
}
