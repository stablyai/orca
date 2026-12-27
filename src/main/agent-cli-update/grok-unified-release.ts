// Channel resolution and release lookup for the unified Grok/Cursor CLI (`agent-host`).

import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { z } from 'zod'
import { resolveAbsoluteDirOverride } from '../../shared/file-access/absolute-dir-override'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { readEnvironmentVariable } from '../../shared/shell/launch/environment-overlay'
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

export function grokConfigLocations(
  env: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform
): {
  grokHome: string
  requirementFiles: string[]
  managedFiles: string[]
  userConfigFile: string
} {
  const readEnv = (name: string) => readEnvironmentVariable(env, name, platform)?.trim()
  const homeDir =
    platform === 'win32'
      ? readEnv('USERPROFILE') || readEnv('HOME') || homedir()
      : readEnv('HOME') || readEnv('USERPROFILE') || homedir()
  const joinPath = (base: string, ...parts: string[]) =>
    platform === 'win32' && (!base.startsWith('/') || base.startsWith('//'))
      ? win32.join(base, ...parts)
      : posix.join(base, ...parts)
  const grokHome = resolveAbsoluteDirOverride(
    readEnv('GROK_HOME'),
    joinPath(homeDir, '.grok'),
    platform
  )
  // Fleet mirrors (`artifact_base`) and mandatory channel pins live in managed/requirements files.
  return {
    grokHome,
    requirementFiles: [
      ...(platform !== 'win32' ? ['/etc/grok/requirements.toml'] : []),
      joinPath(grokHome, 'requirements.toml')
    ],
    managedFiles: [
      ...(platform !== 'win32' ? ['/etc/grok/managed_config.toml'] : []),
      joinPath(grokHome, 'managed_config.toml')
    ],
    userConfigFile: joinPath(grokHome, 'config.toml')
  }
}

async function readGrokChannelPolicy(
  env: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform
): Promise<{ artifactBase: boolean; channel: string | null }> {
  const { requirementFiles, managedFiles, userConfigFile } = grokConfigLocations(env, platform)
  const [requirementTables, managedTables, userTable] = await Promise.all([
    Promise.all(requirementFiles.map(readGrokCliTable)),
    Promise.all(managedFiles.map(readGrokCliTable)),
    readGrokCliTable(userConfigFile)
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
  const override = readEnvironmentVariable(env, 'GROK_UPDATE_CHANNEL', platform)?.trim()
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
