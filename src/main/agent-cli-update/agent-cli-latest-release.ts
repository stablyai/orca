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
import { grokUpdateCheckVersion } from './grok-update-check'

export { grokUnifiedFeed, grokUnifiedPointer, type GrokUnifiedFeed }
import { fetchGitHubPublicApiJson } from '../github/api/github-release-fetch'
import {
  CLAUDE_MANAGED_RUNTIME,
  claudeUpdateChannel
} from '../claude/managed-runtime/claude-managed-runtime'
import { isMuslHost } from '../node-runtime/linux-libc-probe'
import {
  createAgentCliCachedLookup,
  type AgentCliCachedLookup,
  type AgentCliLookupResult
} from './agent-cli-cached-lookup'

/** Where an agent publishes the release its own update command installs. */
export type AgentCliReleaseSource =
  | { kind: 'claude' }
  /** npm's dist-tag named after the user's Claude update channel. */
  | { kind: 'claude-npm' }
  | { kind: 'npm'; package: string }
  | { kind: 'homebrew-cask'; cask: string }
  | { kind: 'github'; repo: string; tagPrefix: string }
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
/** No single release lookup waits longer than this, so a version check always settles. */
export const RELEASE_LOOKUP_TIMEOUT_MS = 10_000
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/

const versionFieldSchema = lazyZodSchema(() => z.object({ version: z.string().regex(VERSION) }))
const githubReleaseSchema = lazyZodSchema(() => z.object({ tag_name: z.string() }))
// Other entries may change shape; only the agents Orca reads must parse.
const acpRegistrySchema = lazyZodSchema(() =>
  z.object({
    agents: z.array(z.object({ id: z.string(), version: z.unknown() }))
  })
)

type VersionLookup = {
  lookup: AgentCliCachedLookup<string>
  fetchVersion: () => Promise<string>
}
const versionLookups = new Map<string, VersionLookup>()

function versionLookup(
  key: string,
  fetchVersion: () => Promise<string>
): AgentCliCachedLookup<string> {
  let known = versionLookups.get(key)
  if (known) {
    // Once the answer is due again, it is asked with this call's inputs: the launch environment may have changed.
    known.fetchVersion = fetchVersion
  } else {
    const created: VersionLookup = {
      fetchVersion,
      lookup: createAgentCliCachedLookup(`${key} release`, () => created.fetchVersion())
    }
    versionLookups.set(key, (known = created))
  }
  return known.lookup
}

function lookUpVersion(
  key: string,
  fetchVersion: () => Promise<string>
): Promise<AgentCliLookupResult<string>> {
  return versionLookup(key, fetchVersion).withFreshness()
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
  return versionFieldSchema.parse(await fetchJson(url)).version
}

// The version `brew upgrade` installs, which can trail the release the cask follows.
async function homebrewCaskVersion(cask: string): Promise<string> {
  const url = `https://formulae.brew.sh/api/cask/${encodeURIComponent(cask)}.json`
  return versionFieldSchema.parse(await fetchJson(url)).version
}

async function githubLatest(repo: string, tagPrefix: string): Promise<string> {
  const url = `https://api.github.com/repos/${repo}/releases/latest`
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
  for (const { lookup } of versionLookups.values()) {
    lookup.invalidate()
  }
  acpRegistryLookup.invalidate()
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
    case 'claude':
      return refreshClaudeLatest()
    case 'claude-npm':
      // Reads the channel with the release, hourly, as Orca's own Claude lookup does.
      return lookUpVersion('npm @anthropic-ai/claude-code channel', async () =>
        npmDistTagVersion('@anthropic-ai/claude-code', await claudeUpdateChannel())
      )
    case 'npm':
      return lookUpVersion(`npm ${source.package}`, () => npmDistTagVersion(source.package))
    case 'homebrew-cask':
      return lookUpVersion(`Homebrew ${source.cask}`, () => homebrewCaskVersion(source.cask))
    case 'github':
      return lookUpVersion(`GitHub ${source.repo}`, () =>
        githubLatest(source.repo, source.tagPrefix)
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
    case 'grok-update-check': {
      // Each build answers by its own rules, and a channel switch installs another build.
      const lookup = versionLookup(`Grok ${source.installed} at ${source.program}`, () =>
        grokUpdateCheckVersion(source.program, source.env)
      )
      // Grok can take a minute to give up on a feed: this check moves on and a later one reads the answer.
      return waitForPromiseWithSignal(
        lookup.withFreshness(afterUpdate ? { onDemandTtlMs: 0 } : undefined),
        AbortSignal.timeout(RELEASE_LOOKUP_TIMEOUT_MS)
      ).catch(() => ({ value: lookup.last(), fresh: false }))
    }
  }
}
