import { posix, win32, join } from 'node:path'
import { homedir } from 'node:os'
import type { Stats } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import { parse as parseYaml } from 'yaml'
import {
  openLocalRegularFile,
  readLocalFileBounded
} from '../filesystem/local-file-io/local-regular-file-read'
import { resolveAbsoluteDirOverride } from '#shared/file-access/absolute-dir-override'
import { readEnvironmentVariable } from '#shared/shell/launch/environment-overlay'
import { isPlainRecord } from '#shared/validation/plain-record'

const MAX_CONFIG_BYTES = 256 * 1024

export function resolveGajaeCodeHomeForEnv(
  env: Readonly<Record<string, string | undefined>>,
  homePath: string,
  platform: NodeJS.Platform = process.platform
): string {
  const pathApi = platform === 'win32' ? win32 : posix
  const fallback = pathApi.join(homePath, '.gjc', 'agent')
  const configured = readEnvironmentVariable(env, 'GJC_CODING_AGENT_DIR', platform)?.trim()
  if (configured && pathApi.isAbsolute(configured)) {
    return resolveAbsoluteDirOverride(configured, fallback, platform)
  }
  // GJC_CONFIG_DIR renames the config root, not the agent directory.
  const configDir = readEnvironmentVariable(env, 'GJC_CONFIG_DIR', platform)?.trim()
  if (configDir && !pathApi.normalize(configDir).split(/[\\/]/).includes('..')) {
    return pathApi.join(homePath, configDir, 'agent')
  }
  return fallback
}

/** The home GJC keeps its folder under: on Windows its runtime reads USERPROFILE, whatever HOME a
 *  Unix-like shell set. */
export function gajaeCodeUserHome(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform
): string {
  const [first, second] = platform === 'win32' ? ['USERPROFILE', 'HOME'] : ['HOME', 'USERPROFILE']
  return (
    readEnvironmentVariable(env, first, platform)?.trim() ||
    readEnvironmentVariable(env, second, platform)?.trim() ||
    homedir()
  )
}

async function readYamlRecord(file: string): Promise<Record<string, unknown> | undefined> {
  let opened: { handle: FileHandle; stats: Stats }
  try {
    opened = await openLocalRegularFile(file)
  } catch {
    return undefined
  }
  try {
    if (opened.stats.size > MAX_CONFIG_BYTES) {
      return undefined
    }
    const buffer = await readLocalFileBounded(opened.handle, MAX_CONFIG_BYTES, opened.stats.size)
    const parsed: unknown = parseYaml(buffer.toString('utf8'), {
      logLevel: 'error',
      maxAliasCount: 25
    })
    return isPlainRecord(parsed) ? parsed : undefined
  } catch {
    return undefined
  } finally {
    await opened.handle.close().catch(() => undefined)
  }
}

export async function gajaeCodeUpdateChannel(
  env: Readonly<Record<string, string | undefined>> = process.env
): Promise<'stable' | 'nightly'> {
  const agentHome = resolveGajaeCodeHomeForEnv(env, gajaeCodeUserHome(env))
  const config = await readYamlRecord(join(agentHome, 'config.yml'))
  return isPlainRecord(config?.startup) && config.startup.updateChannel === 'nightly'
    ? 'nightly'
    : 'stable'
}

export async function gajaeCodeDistTag(
  env: Readonly<Record<string, string>>
): Promise<'latest' | 'nightly'> {
  return (await gajaeCodeUpdateChannel(env)) === 'nightly' ? 'nightly' : 'latest'
}
