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

const GROK_UNIFIED_FEEDS = [
  'https://x.ai/cli',
  'https://storage.googleapis.com/grok-build-public-artifacts/cli'
] as const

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

export async function readGrokChannelPolicy(
  env: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform
): Promise<{ artifactBase: boolean; channel: string | null }> {
  const homeDir =
    platform === 'win32'
      ? env.USERPROFILE?.trim() || env.HOME?.trim() || homedir()
      : env.HOME?.trim() || env.USERPROFILE?.trim() || homedir()
  const grokHome = resolveGrokHomeDir(env, homeDir)
  // Fleet mirrors (`artifact_base`) and mandatory channel pins live in managed/requirements files.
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
  // Fleet mirrors (`artifact_base`) are honored only from managed/requirements files, not config.toml.
  if ([...requirementTables, ...managedTables].some((table) => table?.artifactBase)) {
    return { artifactBase: true, channel: null }
  }
  // Precedence: requirements > GROK_UPDATE_CHANNEL > user config.toml > managed_config.toml.
  const requirementChannel = requirementTables.find((table) => table?.channel)?.channel
  if (requirementChannel) {
    return { artifactBase: false, channel: requirementChannel }
  }
  const override = env.GROK_UPDATE_CHANNEL?.trim()
  if (override) {
    return { artifactBase: false, channel: override }
  }
  const managedChannel = managedTables.findLast((table) => table?.channel)?.channel
  return { artifactBase: false, channel: userTable?.channel ?? managedChannel ?? null }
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

export async function fetchGrokUnifiedLatest(
  feed: GrokUnifiedFeed,
  pointer: 'latest' | 'latest-windows',
  fetchText: (url: string) => Promise<string>,
  versionPattern: RegExp
): Promise<string> {
  let lastError: unknown
  for (const base of GROK_UNIFIED_FEEDS) {
    try {
      const version =
        (await fetchText(`${base}/${feed}/${pointer}`)).trim().split(/\r?\n/, 1)[0]?.trim() ?? ''
      if (!versionPattern.test(version)) {
        throw new Error(`${base}/${feed}/${pointer} answered an unexpected version ${version}`)
      }
      return version
    } catch (error) {
      lastError = error
    }
  }
  throw lastError
}
