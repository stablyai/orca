// The newest release of each agent CLI users install themselves, looked up at most hourly.

import { z } from 'zod'
import { waitForPromiseWithSignal } from '../../shared/concurrency/abort-signal-reason'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { getMainHttpClient } from '../network/http-client'
import {
  fetchGrokUnifiedLatest,
  grokUnifiedFeed,
  grokUnifiedPointer,
  type GrokUnifiedFeed
} from './grok-unified-release'
import { grokUpdateCheckRelease, invalidateGrokUpdateChecks } from './grok-update-check'

export { grokUnifiedFeed, grokUnifiedPointer, type GrokUnifiedFeed }
import { fetchGitHubPublicApiJson } from '../github/api/github-release-fetch'
import {
  CLAUDE_MANAGED_RUNTIME,
  claudeUpdateChannel
} from '../claude/managed-runtime/claude-managed-runtime'
import { isMuslHost } from '../node-runtime/linux-libc-probe'
import { invalidateMiseTools } from './agent-cli-mise-tool'
import { invalidateSystemPackages } from './agent-cli-system-package'
import {
  createAgentCliCachedLookup,
  type AgentCliCachedLookup,
  type AgentCliLookupResult
} from './agent-cli-cached-lookup'

/** Where an agent publishes the release its own update command installs. */
export type AgentCliReleaseSource =
  /** A CLI only its app replaces; `release` is the standalone build a manual update installs. */
  | { kind: 'bundled'; installed: string; release: AgentCliReleaseSource }
  | { kind: 'claude' }
  /** npm's dist-tag named after the user's Claude update channel. */
  | { kind: 'claude-npm' }
  | { kind: 'npm'; package: string; tag?: string }
  | { kind: 'homebrew-cask'; cask: string }
  | { kind: 'homebrew-formula'; formula: string }
  | { kind: 'github'; repo: string; tagPrefix: string; nightly?: boolean }
  | { kind: 'acp-registry'; id: string }
  /** The manifest `agy update` and Google's installer read for this host's build. */
  | { kind: 'agy' }
  /** The public unified Grok/Cursor CLI feed (`unified` or `unified-alpha`). */
  | { kind: 'grok-unified'; env?: Readonly<Record<string, string | undefined>> }
  /** What `program update --check --json` names: the release this Grok build's own update installs here. */
  | {
      kind: 'grok-update-check'
      program: string
      installed: string
      env?: Readonly<Record<string, string | undefined>>
    }

const ACP_REGISTRY = 'https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json'
const AGY_MANIFESTS =
  'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests'
/** No release feed is waited for longer than this, so a version check always settles; mise and system packages set their own limits. */
export const RELEASE_LOOKUP_TIMEOUT_MS = 10_000
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/

const versionFieldSchema = lazyZodSchema(() => z.object({ version: z.string().regex(VERSION) }))
// Old manifests can hold `engines` in another shape.
const npmManifestSchema = lazyZodSchema(() =>
  versionFieldSchema.extend({
    engines: z.object({ node: z.string().optional() }).optional().catch(undefined)
  })
)
const formulaSchema = lazyZodSchema(() =>
  z.object({ versions: z.object({ stable: z.string().regex(VERSION) }) })
)
const githubReleaseSchema = lazyZodSchema(() => z.object({ tag_name: z.string() }))
const githubNightliesSchema = lazyZodSchema(() =>
  z.array(
    z.object({
      tag_name: z.string(),
      prerelease: z.boolean(),
      draft: z.boolean()
    })
  )
)
// Other entries may change shape; only the agents Orca reads must parse.
const acpRegistrySchema = lazyZodSchema(() =>
  z.object({
    agents: z.array(z.object({ id: z.string(), version: z.unknown() }))
  })
)

// `package@version` -> the Node range its manifest declares, kept beside the cached version.
const npmNodeRanges = new Map<string, string | undefined>()

/** The Node range a release read from npm declares, if any. */
export function npmReleaseNodeRange(pkg: string, version: string): string | undefined {
  return npmNodeRanges.get(`${pkg}@${version}`)
}

const versionLookups = new Map<string, AgentCliCachedLookup<string>>()

function lookUpVersion(
  key: string,
  fetchVersion: () => Promise<string>
): Promise<AgentCliLookupResult<string>> {
  let lookup = versionLookups.get(key)
  if (!lookup) {
    lookup = createAgentCliCachedLookup(`${key} release`, fetchVersion)
    versionLookups.set(key, lookup)
  }
  return lookup.withFreshness()
}

async function fetchJson(url: string, accept?: string): Promise<unknown> {
  const response = await getMainHttpClient().fetch(url, {
    ...(accept ? { headers: { Accept: accept } } : {}),
    signal: AbortSignal.timeout(RELEASE_LOOKUP_TIMEOUT_MS)
  })
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    throw new Error(`${url} answered ${response.status}`)
  }
  return response.json()
}

async function fetchText(url: string): Promise<string> {
  const response = await getMainHttpClient().fetch(url, {
    signal: AbortSignal.timeout(RELEASE_LOOKUP_TIMEOUT_MS)
  })
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    throw new Error(`${url} answered ${response.status}`)
  }
  return response.text()
}

async function npmDistTagVersion(pkg: string, tag = 'latest'): Promise<string> {
  const url = `https://registry.npmjs.org/${pkg.replace('/', '%2f')}/${tag}`
  const { version, engines } = npmManifestSchema.parse(await fetchJson(url))
  npmNodeRanges.set(`${pkg}@${version}`, engines?.node)
  return version
}

// The version `brew upgrade` installs, which can trail the release the cask or formula follows.
async function homebrewCaskVersion(cask: string): Promise<string> {
  const url = `https://formulae.brew.sh/api/cask/${encodeURIComponent(cask)}.json`
  return versionFieldSchema.parse(await fetchJson(url)).version
}

async function homebrewFormulaVersion(formula: string): Promise<string> {
  const url = `https://formulae.brew.sh/api/formula/${encodeURIComponent(formula)}.json`
  return formulaSchema.parse(await fetchJson(url)).versions.stable
}

async function githubLatest(repo: string, tagPrefix: string, nightly = false): Promise<string> {
  const releases = `https://api.github.com/repos/${repo}/releases`
  if (nightly) {
    const entries = githubNightliesSchema.parse(
      await fetchGitHubPublicApiJson(`${releases}?per_page=40`, {
        signal: AbortSignal.timeout(RELEASE_LOOKUP_TIMEOUT_MS)
      })
    )
    for (const { tag_name: tag, draft, prerelease } of entries) {
      const version = tag.startsWith(tagPrefix) ? tag.slice(tagPrefix.length) : ''
      if (!draft && prerelease && /^\d+\.\d+\.\d+-nightly\.\d+\.\d+\.g[0-9a-f]+$/.test(version)) {
        return version
      }
    }
    throw new Error(`${repo} has no published nightly release`)
  }
  const url = `${releases}/latest`
  const tag = githubReleaseSchema.parse(
    await fetchGitHubPublicApiJson(url, { signal: AbortSignal.timeout(RELEASE_LOOKUP_TIMEOUT_MS) })
  ).tag_name
  const version = tag.startsWith(tagPrefix) ? tag.slice(tagPrefix.length) : ''
  if (!/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error(`${repo} latest release has an unexpected tag ${tag}`)
  }
  return version
}

async function acpRegistryVersions(): Promise<Map<string, string>> {
  const { agents } = acpRegistrySchema.parse(await fetchJson(ACP_REGISTRY))
  const versions = new Map<string, string>()
  for (const { id, version } of agents) {
    if (typeof version === 'string' && VERSION.test(version)) {
      versions.set(id, version)
    }
  }
  return versions
}

const acpRegistryLookup = createAgentCliCachedLookup('ACP registry release', acpRegistryVersions)

/** Marks healthy cached release answers stale so the next lookup refreshes them immediately. */
export function invalidateAgentCliReleaseCache(): void {
  for (const lookup of versionLookups.values()) {
    lookup.invalidate()
  }
  invalidateGrokUpdateChecks()
  acpRegistryLookup.invalidate()
  invalidateSystemPackages()
  invalidateMiseTools()
  refreshClaude.invalidate()
  CLAUDE_MANAGED_RUNTIME.invalidatePin?.()
}

/** The manifest naming this host's agy build; null where Google ships none. */
export function agyManifestPlatform(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  musl: boolean = isMuslHost()
): string | null {
  const cpu = arch === 'x64' ? 'amd64' : arch === 'arm64' ? 'arm64' : null
  if (!cpu) {
    return null
  }
  if (platform === 'darwin' || platform === 'win32') {
    return `${platform === 'darwin' ? 'darwin' : 'windows'}_${cpu}`
  }
  return platform === 'linux' ? `linux_${cpu}${musl ? '_musl' : ''}` : null
}

async function agyLatest(platform: string): Promise<string> {
  return versionFieldSchema.parse(await fetchJson(`${AGY_MANIFESTS}/${platform}.json`)).version
}

// The managed pin owns the hourly TTL. Back off failed CLI checks without delaying manual installs.
const refreshClaude = createAgentCliCachedLookup('Claude release', async () => {
  if (!CLAUDE_MANAGED_RUNTIME.refreshPin) {
    return false
  }
  await CLAUDE_MANAGED_RUNTIME.refreshPin()
  return true
})

async function refreshClaudeLatest(): Promise<AgentCliLookupResult<string>> {
  // Leave a slow shared lookup running so the next check can use its cached answer.
  const refresh = await waitForPromiseWithSignal(
    refreshClaude.withFreshness({ onDemandTtlMs: 0 }),
    AbortSignal.timeout(RELEASE_LOOKUP_TIMEOUT_MS)
  ).catch((error: unknown) => {
    console.warn('[agent-cli-update] Claude release lookup failed:', error)
    return { value: false, fresh: false }
  })
  const pin = CLAUDE_MANAGED_RUNTIME.pinWithFreshness?.()
  return {
    value: (pin ? pin.value : CLAUDE_MANAGED_RUNTIME.pin())?.version ?? null,
    fresh: refresh.fresh && refresh.value === true && pin?.fresh === true
  }
}

/** `afterUpdate` asks a CLI that names its own release again, since its update may have changed the answer. */
export async function latestAgentCliRelease(
  source: AgentCliReleaseSource,
  afterUpdate = false
): Promise<string | null> {
  return (await latestAgentCliReleaseWithFreshness(source, afterUpdate)).value
}

export async function latestAgentCliReleaseWithFreshness(
  source: AgentCliReleaseSource,
  afterUpdate = false
): Promise<AgentCliLookupResult<string>> {
  const unavailable = { value: null, fresh: false }
  switch (source.kind) {
    case 'bundled':
      // A failed standalone update that re-resolves to the bundle must not verify against the bundle.
      return afterUpdate
        ? latestAgentCliReleaseWithFreshness(source.release)
        : { value: source.installed, fresh: false }
    case 'claude':
      return refreshClaudeLatest()
    case 'claude-npm':
      // Reads the channel with the release, hourly, as Orca's own Claude lookup does.
      return lookUpVersion('npm @anthropic-ai/claude-code channel', async () =>
        npmDistTagVersion('@anthropic-ai/claude-code', await claudeUpdateChannel())
      )
    case 'npm':
      return lookUpVersion(`npm ${source.package}${source.tag ? `@${source.tag}` : ''}`, () =>
        npmDistTagVersion(source.package, source.tag)
      )
    case 'homebrew-cask':
      return lookUpVersion(`Homebrew ${source.cask}`, () => homebrewCaskVersion(source.cask))
    case 'homebrew-formula':
      return lookUpVersion(`Homebrew formula ${source.formula}`, () =>
        homebrewFormulaVersion(source.formula)
      )
    case 'github':
      return lookUpVersion(`GitHub ${source.repo}${source.nightly ? ' nightly' : ''}`, () =>
        githubLatest(source.repo, source.tagPrefix, source.nightly)
      )
    case 'acp-registry': {
      const registry = await acpRegistryLookup.withFreshness()
      const value = registry.value?.get(source.id) ?? null
      return { value, fresh: registry.fresh && value !== null }
    }
    case 'agy': {
      const platform = agyManifestPlatform()
      return platform ? lookUpVersion(`agy ${platform}`, () => agyLatest(platform)) : unavailable
    }
    case 'grok-unified': {
      const feed = await grokUnifiedFeed(source.env)
      if (!feed) {
        return unavailable
      }
      const pointer = grokUnifiedPointer()
      return lookUpVersion(`grok-unified ${feed} ${pointer}`, () =>
        fetchGrokUnifiedLatest(feed, pointer, fetchText, VERSION)
      )
    }
    case 'grok-update-check':
      return grokUpdateCheckRelease(source, afterUpdate, RELEASE_LOOKUP_TIMEOUT_MS)
  }
}
