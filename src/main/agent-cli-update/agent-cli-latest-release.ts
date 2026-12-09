// The newest release of each agent CLI users install themselves, looked up at most hourly.

import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { resolveGrokHomeDir } from '../../shared/agent-hook-listener/providers/grok/grok-session-paths'
import { withoutByteOrderMark } from '../../shared/text/byte-order-mark'
import { getMainHttpClient } from '../network/http-client'
import { fetchGitHubPublicApiJson } from '../github/api/github-release-fetch'
import {
  CLAUDE_MANAGED_RUNTIME,
  claudeUpdateChannel
} from '../claude/managed-runtime/claude-managed-runtime'
import { isMuslHost } from '../node-runtime/linux-libc-probe'

/** Where an agent publishes the release its own update command installs. */
export type AgentCliReleaseSource =
  | { kind: 'claude' }
  /** npm's dist-tag named after the user's Claude update channel. */
  | { kind: 'claude-npm' }
  | { kind: 'npm'; package: string }
  | { kind: 'github'; repo: string; tagPrefix: string }
  | { kind: 'acp-registry'; id: string }
  /** The manifest `agy update` and Google's installer read for this host's build. */
  | { kind: 'agy' }
  /** The public unified Grok/Cursor CLI feed (`unified` or `unified-alpha`). */
  | { kind: 'grok-unified'; env?: Readonly<Record<string, string | undefined>> }

const ACP_REGISTRY = 'https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json'
const AGY_MANIFESTS =
  'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests'
const GROK_UNIFIED_FEEDS = [
  'https://x.ai/cli',
  'https://storage.googleapis.com/grok-build-public-artifacts/cli'
] as const
const REFRESH_MS = 60 * 60_000
/** No single release lookup waits longer than this, so a version check always settles. */
export const RELEASE_LOOKUP_TIMEOUT_MS = 10_000
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/

const npmDistTagSchema = lazyZodSchema(() => z.object({ version: z.string().regex(VERSION) }))
const githubReleaseSchema = lazyZodSchema(() => z.object({ tag_name: z.string() }))
const agyManifestSchema = lazyZodSchema(() => z.object({ version: z.string().regex(VERSION) }))
const grokConfigSchema = lazyZodSchema(() =>
  z.object({
    cli: z
      .object({
        channel: z.unknown().optional(),
        artifact_base: z.unknown().optional()
      })
      .optional()
  })
)
// Other entries may change shape; only the agents Orca reads must parse.
const acpRegistrySchema = lazyZodSchema(() =>
  z.object({
    agents: z.array(z.object({ id: z.string(), version: z.unknown() }))
  })
)

/** Asks at most hourly with one request in flight; a failure waits out the hour on the last answer. */
function hourly<T>(name: string, fetchValue: () => Promise<T>): () => Promise<T | null> {
  let last: { value: T | null; at: number } | null = null
  let lookup: Promise<void> | null = null
  return async () => {
    if (!last || Date.now() - last.at >= REFRESH_MS) {
      lookup ??= fetchValue()
        .then((value) => {
          last = { value, at: Date.now() }
        })
        .catch((error: unknown) => {
          // Waits out the hour too, so an offline host isn't asked again on every chat start.
          last = { value: last?.value ?? null, at: Date.now() }
          console.warn(`[agent-cli-update] ${name} release lookup failed:`, error)
        })
        .finally(() => {
          lookup = null
        })
      await lookup
    }
    return last?.value ?? null
  }
}

const versionLookups = new Map<string, () => Promise<string | null>>()

function lookUpVersion(key: string, fetchVersion: () => Promise<string>): Promise<string | null> {
  let lookup = versionLookups.get(key)
  if (!lookup) {
    lookup = hourly(key, fetchVersion)
    versionLookups.set(key, lookup)
  }
  return lookup()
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

export type GrokUnifiedFeed = 'unified' | 'unified-alpha'

function mapUnifiedGrokChannel(channel: string): GrokUnifiedFeed | null {
  switch (channel.trim().toLowerCase()) {
    case 'unified':
    case 'unified-stable':
    case 'stable':
      return 'unified'
    case 'unified-alpha':
    case 'alpha':
      return 'unified-alpha'
    default:
      return null
  }
}

async function readGrokCliTable(
  path: string
): Promise<{ channel?: string; artifactBase?: string } | null> {
  let raw: string
  try {
    raw = await readFile(path, 'utf8')
  } catch {
    return null
  }
  try {
    const parsed = grokConfigSchema.safeParse(parseToml(withoutByteOrderMark(raw)))
    if (!parsed.success || !parsed.data.cli) {
      return null
    }
    const channel =
      typeof parsed.data.cli.channel === 'string' ? parsed.data.cli.channel.trim() : ''
    const artifactBase =
      typeof parsed.data.cli.artifact_base === 'string' ? parsed.data.cli.artifact_base.trim() : ''
    return {
      ...(channel ? { channel } : {}),
      ...(artifactBase ? { artifactBase } : {})
    }
  } catch {
    return null
  }
}

/** Public unified Grok/Cursor feed this host follows; null for custom/enterprise channels or mirrors. */
export async function grokUnifiedFeed(
  env: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform
): Promise<GrokUnifiedFeed | null> {
  const homeDir =
    platform === 'win32'
      ? env.USERPROFILE?.trim() || env.HOME?.trim() || homedir()
      : env.HOME?.trim() || env.USERPROFILE?.trim() || homedir()
  const grokHome = resolveGrokHomeDir(env, homeDir)
  // Fleet mirrors (`artifact_base`) and mandatory channel pins live in managed/requirements files.
  const policyFiles = [
    ...(platform !== 'win32' ? ['/etc/grok/requirements.toml'] : []),
    join(grokHome, 'requirements.toml'),
    join(grokHome, 'managed_config.toml')
  ]
  const [policyTables, userTable] = await Promise.all([
    Promise.all(policyFiles.map(readGrokCliTable)),
    readGrokCliTable(join(grokHome, 'config.toml'))
  ])
  // Fleet mirrors (`artifact_base`) are honored only from managed/requirements files, not config.toml.
  if (policyTables.some((table) => table?.artifactBase)) {
    return null
  }
  // Requirements files outrank GROK_UPDATE_CHANNEL; managed_config only supplies a default below it.
  const requirementChannel = policyTables.slice(0, -1).find((table) => table?.channel)?.channel
  if (requirementChannel) {
    return mapUnifiedGrokChannel(requirementChannel)
  }
  const override = env.GROK_UPDATE_CHANNEL?.trim()
  if (override) {
    return mapUnifiedGrokChannel(override)
  }
  const channel = userTable?.channel ?? policyTables.at(-1)?.channel
  return channel ? mapUnifiedGrokChannel(channel) : 'unified'
}

export function grokUnifiedPointer(
  platform: NodeJS.Platform = process.platform
): 'latest' | 'latest-windows' {
  return platform === 'win32' ? 'latest-windows' : 'latest'
}

async function grokUnifiedLatest(
  feed: GrokUnifiedFeed,
  pointer: 'latest' | 'latest-windows'
): Promise<string> {
  let lastError: unknown
  for (const base of GROK_UNIFIED_FEEDS) {
    try {
      const version =
        (await fetchText(`${base}/${feed}/${pointer}`)).trim().split(/\r?\n/, 1)[0]?.trim() ?? ''
      if (!VERSION.test(version)) {
        throw new Error(`${base}/${feed}/${pointer} answered an unexpected version ${version}`)
      }
      return version
    } catch (error) {
      lastError = error
    }
  }
  throw lastError
}

async function npmDistTagVersion(pkg: string, tag = 'latest'): Promise<string> {
  const url = `https://registry.npmjs.org/${pkg.replace('/', '%2f')}/${tag}`
  return npmDistTagSchema.parse(await fetchJson(url)).version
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

const acpRegistryLookup = hourly('ACP registry', acpRegistryVersions)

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
  return agyManifestSchema.parse(await fetchJson(`${AGY_MANIFESTS}/${platform}.json`)).version
}

async function refreshClaudeLatest(): Promise<string | null> {
  // Shares Orca's own Claude lookup, which follows the user's update channel.
  await CLAUDE_MANAGED_RUNTIME.refreshPin?.(AbortSignal.timeout(RELEASE_LOOKUP_TIMEOUT_MS)).catch(
    (error: unknown) => {
      console.warn('[agent-cli-update] Claude release lookup failed:', error)
    }
  )
  return CLAUDE_MANAGED_RUNTIME.pin()?.version ?? null
}

export async function latestAgentCliRelease(source: AgentCliReleaseSource): Promise<string | null> {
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
    case 'github':
      return lookUpVersion(`GitHub ${source.repo}`, () =>
        githubLatest(source.repo, source.tagPrefix)
      )
    case 'acp-registry':
      return (await acpRegistryLookup())?.get(source.id) ?? null
    case 'agy': {
      const platform = agyManifestPlatform()
      return platform ? lookUpVersion(`agy ${platform}`, () => agyLatest(platform)) : null
    }
    case 'grok-unified': {
      const feed = await grokUnifiedFeed(source.env)
      if (!feed) {
        return null
      }
      const pointer = grokUnifiedPointer()
      return lookUpVersion(`grok-unified ${feed} ${pointer}`, () =>
        grokUnifiedLatest(feed, pointer)
      )
    }
  }
}
