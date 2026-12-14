// Channel resolution and release lookup for the unified Grok/Cursor CLI (`agent-host`).

import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { resolveGrokHomeDir } from '../../shared/agent-hook-listener/providers/grok/grok-session-paths'
import { withoutByteOrderMark } from '../../shared/text/byte-order-mark'

export type GrokUnifiedFeed = 'unified' | 'unified-alpha'
export type GrokNativeChannel = 'stable' | 'alpha' | 'enterprise'

const GROK_RELEASE_FEEDS = [
  'https://x.ai/cli',
  'https://storage.googleapis.com/grok-build-public-artifacts/cli'
] as const

const grokConfigSchema = lazyZodSchema(() =>
  z.object({
    cli: z
      .object({
        channel: z.unknown().optional(),
        artifact_base: z.unknown().optional(),
        update_base: z.unknown().optional(),
        installer: z.unknown().optional()
      })
      .optional()
  })
)

export function mapNativeGrokChannel(channel: string): GrokNativeChannel | null {
  switch (channel.trim().toLowerCase()) {
    case 'stable':
      return 'stable'
    case 'alpha':
      return 'alpha'
    case 'enterprise':
      return 'enterprise'
    default:
      return null
  }
}

export function mapUnifiedGrokChannel(
  channel: string,
  explicitOnly = false
): GrokUnifiedFeed | null {
  switch (channel.trim().toLowerCase()) {
    case 'unified':
    case 'unified-stable':
      return 'unified'
    case 'unified-alpha':
      return 'unified-alpha'
    case 'stable':
      return explicitOnly ? null : 'unified'
    case 'alpha':
      return explicitOnly ? null : 'unified-alpha'
    default:
      return null
  }
}

type GrokCliTable = {
  channel?: string
  artifactBase?: string
  updateBase?: string
  installer?: string
}

async function readGrokCliTable(path: string): Promise<GrokCliTable | null> {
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
    const updateBase =
      typeof parsed.data.cli.update_base === 'string' ? parsed.data.cli.update_base.trim() : ''
    const installer =
      typeof parsed.data.cli.installer === 'string'
        ? parsed.data.cli.installer.trim().toLowerCase()
        : ''
    return {
      ...(channel ? { channel } : {}),
      ...(artifactBase ? { artifactBase } : {}),
      ...(updateBase ? { updateBase } : {}),
      ...(installer ? { installer } : {})
    }
  } catch {
    return null
  }
}

export async function readGrokChannelPolicy(
  env: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform
): Promise<{
  artifactBase: boolean
  updateBase: boolean
  channel: string | null
  installer: string | null
}> {
  const homeDir =
    platform === 'win32'
      ? env.USERPROFILE?.trim() || env.HOME?.trim() || homedir()
      : env.HOME?.trim() || env.USERPROFILE?.trim() || homedir()
  const grokHome = resolveGrokHomeDir(env, homeDir)
  // Fleet mirrors (`artifact_base` / `update_base`) and mandatory channel pins live in managed/requirements files.
  const requirementFiles = [
    ...(platform !== 'win32' ? ['/etc/grok/requirements.toml'] : []),
    join(grokHome, 'requirements.toml')
  ]
  const managedFiles = [
    ...(platform !== 'win32' ? ['/etc/grok/managed_config.toml'] : []),
    join(grokHome, 'managed_config.toml')
  ]
  const [requirementTables, managedTables, userTable] = await Promise.all([
    Promise.all(requirementFiles.map(readGrokCliTable)),
    Promise.all(managedFiles.map(readGrokCliTable)),
    readGrokCliTable(join(grokHome, 'config.toml'))
  ])
  const installer = userTable?.installer ?? null
  const policyTables = [...requirementTables, ...managedTables]
  // Fleet mirrors (`artifact_base` / `update_base`) are honored only from managed/requirements files, not config.toml.
  // `update_base` redirects only native 1.x builds; unified channels still read `artifact_base`.
  const artifactBase = policyTables.some((table) => Boolean(table?.artifactBase))
  const updateBase = policyTables.some((table) => Boolean(table?.updateBase))
  if (artifactBase) {
    return { artifactBase: true, updateBase, channel: null, installer }
  }
  // Precedence: requirements > GROK_UPDATE_CHANNEL > user config.toml > managed_config.toml.
  const requirementChannel = requirementTables.find((table) => table?.channel)?.channel
  if (requirementChannel) {
    return { artifactBase: false, updateBase, channel: requirementChannel, installer }
  }
  const override = env.GROK_UPDATE_CHANNEL?.trim()
  if (override) {
    return { artifactBase: false, updateBase, channel: override, installer }
  }
  const managedChannel = managedTables.findLast((table) => table?.channel)?.channel
  return {
    artifactBase: false,
    updateBase,
    channel: userTable?.channel ?? managedChannel ?? null,
    installer
  }
}

/** Public unified Grok/Cursor feed this host follows; null for custom/enterprise channels or mirrors. */
export async function grokUnifiedFeed(
  env: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform
): Promise<GrokUnifiedFeed | null> {
  const policy = await readGrokChannelPolicy(env, platform)
  if (policy.artifactBase) {
    return null
  }
  return policy.channel ? mapUnifiedGrokChannel(policy.channel) : 'unified'
}

export function grokUnifiedPointer(
  platform: NodeJS.Platform = process.platform
): 'latest' | 'latest-windows' {
  return platform === 'win32' ? 'latest-windows' : 'latest'
}

async function fetchGrokFeedVersion(
  path: string,
  fetchText: (url: string) => Promise<string>,
  versionPattern: RegExp
): Promise<string> {
  let lastError: unknown
  for (const base of GROK_RELEASE_FEEDS) {
    try {
      const version =
        (await fetchText(`${base}/${path}`)).trim().split(/\r?\n/, 1)[0]?.trim() ?? ''
      if (!versionPattern.test(version)) {
        throw new Error(`${base}/${path} answered an unexpected version ${version}`)
      }
      return version
    } catch (error) {
      lastError = error
    }
  }
  throw lastError
}

export function fetchGrokUnifiedLatest(
  feed: GrokUnifiedFeed,
  pointer: 'latest' | 'latest-windows',
  fetchText: (url: string) => Promise<string>,
  versionPattern: RegExp
): Promise<string> {
  return fetchGrokFeedVersion(`${feed}/${pointer}`, fetchText, versionPattern)
}

export function fetchGrokNativeLatest(
  channel: GrokNativeChannel,
  fetchText: (url: string) => Promise<string>,
  versionPattern: RegExp
): Promise<string> {
  return fetchGrokFeedVersion(channel, fetchText, versionPattern)
}
