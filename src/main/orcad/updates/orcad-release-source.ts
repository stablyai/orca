import { isValidAppVersion } from '../../../shared/app-lifecycle/identity/app-version'
import { ORCAD_UPDATE_RELEASE_BASE_URL_TEST_ENV } from '../../../shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'

const DEFAULT_RELEASES_BASE_URL = 'https://github.com/stablyai/orca/releases'
const CHECKSUMS_FILENAME = 'orca-server-sha256sums.txt'
const MAX_REDIRECT_HOPS = 10
const FETCH_TIMEOUT_MS = 60_000

const SAFE_TAG_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

export type LinuxServerArch = 'x64' | 'arm64'

export type OrcadReleaseTarget = {
  tag: string
  version: string
  assetName: string
  tarballUrl: string
  expectedSha256: string
}

export type OrcadReleaseResolution =
  | { available: true; release: OrcadReleaseTarget }
  | { available: false; reason: 'not-published' | 'asset-missing' | 'non-stable-latest' }

export function orcadLinuxServerAssetName(arch: LinuxServerArch): string {
  return `orca-server-linux-${arch}.tar.gz`
}

export function assertVerifiedReleaseUrl(rawUrl: string, allowLoopbackHttp: boolean): URL {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new Error(`Invalid release URL: ${rawUrl}`)
  }
  if (parsed.protocol === 'https:') {
    return parsed
  }
  if (allowLoopbackHttp && parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(parsed.hostname)) {
    return parsed
  }
  throw new Error(
    `Refusing non-HTTPS release URL (${parsed.protocol}//${parsed.host}): release downloads require HTTPS.`
  )
}

export function resolveOrcadReleaseBaseUrl(override?: string): {
  baseUrl: string
  allowLoopbackHttp: boolean
} {
  const trimmed = override?.trim()
  if (trimmed) {
    const parsed = assertVerifiedReleaseUrl(trimmed, true)
    return {
      baseUrl: parsed.toString().replace(/\/+$/, ''),
      allowLoopbackHttp: parsed.protocol === 'http:'
    }
  }
  return { baseUrl: DEFAULT_RELEASES_BASE_URL, allowLoopbackHttp: false }
}

export async function fetchWithVerifiedRedirects(
  initialUrl: string,
  options: {
    method?: 'GET' | 'HEAD'
    allowLoopbackHttp: boolean
    signal?: AbortSignal
    headersTimeoutOnly?: boolean
    timeoutMs?: number
    fetcher?: typeof fetch
  }
): Promise<{ response: Response; finalUrl: string }> {
  const fetcher = options.fetcher ?? fetch
  const method = options.method ?? 'GET'
  const timeoutMs = options.timeoutMs ?? FETCH_TIMEOUT_MS
  let current = assertVerifiedReleaseUrl(initialUrl, options.allowLoopbackHttp).toString()

  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
    const hopController = options.headersTimeoutOnly ? new AbortController() : null
    const hopTimer = hopController
      ? setTimeout(
          () => hopController.abort(new Error(`Release request timed out after ${timeoutMs}ms.`)),
          timeoutMs
        )
      : null
    const signal = hopController
      ? options.signal
        ? AbortSignal.any([options.signal, hopController.signal])
        : hopController.signal
      : options.signal
        ? AbortSignal.any([options.signal, AbortSignal.timeout(timeoutMs)])
        : AbortSignal.timeout(timeoutMs)
    let response: Response
    try {
      response = await fetcher(current, {
        method,
        redirect: 'manual',
        signal
      })
    } finally {
      if (hopTimer) {
        clearTimeout(hopTimer)
      }
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location')
      if (!location) {
        throw new Error(`Release server returned redirect ${response.status} without Location.`)
      }
      if (hop === MAX_REDIRECT_HOPS) {
        throw new Error(`Release request exceeded ${MAX_REDIRECT_HOPS} redirects.`)
      }
      // Drain ignored redirect body before following the next hop.
      await response.body?.cancel().catch(() => undefined)
      current = assertVerifiedReleaseUrl(
        new URL(location, current).toString(),
        options.allowLoopbackHttp
      ).toString()
      continue
    }
    return { response, finalUrl: current }
  }
  throw new Error(`Release request exceeded ${MAX_REDIRECT_HOPS} redirects.`)
}

export function parseOrcadSha256Sums(text: string, assetName: string): string | null {
  const matches = new Set<string>()
  for (const rawLine of text.split(/\r?\n/u)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) {
      continue
    }
    const parsed = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(line)
    if (!parsed) {
      continue
    }
    const digest = parsed[1].toLowerCase()
    const file = parsed[2].trim().replace(/^\.\//, '')
    if (file === assetName) {
      matches.add(digest)
    }
  }
  if (matches.size === 0) {
    return null
  }
  if (matches.size > 1) {
    throw new Error(
      `Conflicting SHA-256 checksums found for ${assetName} in ${CHECKSUMS_FILENAME}.`
    )
  }
  return [...matches][0]
}

function normalizeTagToVersion(tag: string): string {
  if (!SAFE_TAG_PATTERN.test(tag) || tag.includes('..')) {
    throw new Error(`Invalid release tag: ${JSON.stringify(tag)}`)
  }
  const version = tag.startsWith('v') ? tag.slice(1) : tag
  if (!isValidAppVersion(version)) {
    throw new Error(`Release tag ${JSON.stringify(tag)} is not a valid app version.`)
  }
  return version
}

async function resolveLatestStableTag(
  baseUrl: string,
  allowLoopbackHttp: boolean,
  signal: AbortSignal | undefined,
  fetcher?: typeof fetch
): Promise<{ tag: string; version: string } | null> {
  const { response, finalUrl } = await fetchWithVerifiedRedirects(`${baseUrl}/latest`, {
    method: 'HEAD',
    allowLoopbackHttp,
    signal,
    fetcher
  })
  await response.body?.cancel().catch(() => undefined)
  if (response.status === 404) {
    return null
  }
  if (!response.ok) {
    throw new Error(`Failed to resolve latest release (HTTP ${response.status}).`)
  }
  const match = /\/tag\/([^/?#]+)$/.exec(new URL(finalUrl).pathname)
  if (!match?.[1]) {
    throw new Error(`Latest release redirect did not name a tag (${finalUrl}).`)
  }
  const tag = decodeURIComponent(match[1])
  return { tag, version: normalizeTagToVersion(tag) }
}

export async function resolveOrcadReleaseTarget(options: {
  arch: LinuxServerArch
  targetTag?: string
  baseUrlOverride?: string
  signal?: AbortSignal
  fetcher?: typeof fetch
}): Promise<OrcadReleaseResolution> {
  const { baseUrl, allowLoopbackHttp } = resolveOrcadReleaseBaseUrl(
    options.baseUrlOverride ?? process.env[ORCAD_UPDATE_RELEASE_BASE_URL_TEST_ENV]
  )
  let tag: string
  let version: string
  if (options.targetTag) {
    tag = options.targetTag.trim()
    version = normalizeTagToVersion(tag)
  } else {
    const latest = await resolveLatestStableTag(
      baseUrl,
      allowLoopbackHttp,
      options.signal,
      options.fetcher
    )
    if (!latest) {
      return { available: false, reason: 'not-published' }
    }
    if (latest.version.includes('-')) {
      return { available: false, reason: 'non-stable-latest' }
    }
    tag = latest.tag
    version = latest.version
  }

  const assetName = orcadLinuxServerAssetName(options.arch)
  const downloadBase = `${baseUrl}/download/${encodeURIComponent(tag)}`
  const checksumsUrl = `${downloadBase}/${CHECKSUMS_FILENAME}`
  const { response } = await fetchWithVerifiedRedirects(checksumsUrl, {
    method: 'GET',
    allowLoopbackHttp,
    signal: options.signal,
    fetcher: options.fetcher
  })
  if (response.status === 404) {
    await response.body?.cancel().catch(() => undefined)
    return { available: false, reason: 'not-published' }
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    throw new Error(`Failed to fetch ${CHECKSUMS_FILENAME} (HTTP ${response.status}).`)
  }
  const text = await response.text()
  const expectedSha256 = parseOrcadSha256Sums(text, assetName)
  if (!expectedSha256) {
    return { available: false, reason: 'asset-missing' }
  }
  return {
    available: true,
    release: {
      tag,
      version,
      assetName,
      tarballUrl: `${downloadBase}/${assetName}`,
      expectedSha256
    }
  }
}
