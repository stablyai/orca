import { posix, win32, join } from 'node:path'
import { homedir } from 'node:os'
import type { Stats } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import { parse as parseYaml } from 'yaml'
import {
  openLocalRegularFile,
  readLocalFileBounded
} from '../filesystem/local-file-io/local-regular-file-read'
import { resolveAbsoluteDirOverride } from '../../shared/file-access/absolute-dir-override'
import { isRecord } from '../../shared/agent-status/child-work/agent-status-child-work-value-guards'

const MAX_CONFIG_BYTES = 256 * 1024

export function resolveGajaeCodeHomeForEnv(
  env: Readonly<Record<string, string | undefined>>,
  homePath: string,
  platform: NodeJS.Platform = process.platform
): string {
  const pathApi = platform === 'win32' ? win32 : posix
  const fallback = pathApi.join(homePath, '.gjc', 'agent')
  const configured = env.GJC_CODING_AGENT_DIR?.trim()
  if (configured && pathApi.isAbsolute(configured)) {
    return resolveAbsoluteDirOverride(configured, fallback, platform)
  }
  // GJC_CONFIG_DIR renames the config root, not the agent directory.
  const configDir = env.GJC_CONFIG_DIR?.trim()
  if (configDir && !pathApi.normalize(configDir).split(/[\\/]/).includes('..')) {
    return pathApi.join(homePath, configDir, 'agent')
  }
  return fallback
}

function firstModelFromRole(value: unknown): string | undefined {
  const selectors = Array.isArray(value) ? value : [value]
  for (const selector of selectors) {
    if (typeof selector !== 'string') {
      continue
    }
    // GJC flattens comma-delimited fallback chains; the first selector wins.
    for (const candidate of selector.split(',')) {
      const model = candidate
        .trim()
        .replace(/:(?:inherit|off|minimal|low|medium|high|xhigh|max)$/, '')
      if (model) {
        return model
      }
    }
  }
  return undefined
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
    return isRecord(parsed) ? parsed : undefined
  } catch {
    return undefined
  } finally {
    await opened.handle.close().catch(() => undefined)
  }
}

function defaultRole(container: unknown): string | undefined {
  return isRecord(container) && isRecord(container.modelRoles)
    ? firstModelFromRole(container.modelRoles.default)
    : undefined
}

export async function gajaeCodeUpdateChannel(
  env: Readonly<Record<string, string | undefined>> = process.env
): Promise<'stable' | 'nightly'> {
  const agentHome = resolveGajaeCodeHomeForEnv(
    env,
    env.HOME?.trim() || env.USERPROFILE?.trim() || homedir()
  )
  const config = await readYamlRecord(join(agentHome, 'config.yml'))
  return isRecord(config?.startup) && config.startup.updateChannel === 'nightly'
    ? 'nightly'
    : 'stable'
}

export async function gajaeCodeDistTag(
  env: Readonly<Record<string, string>>
): Promise<'latest' | 'nightly'> {
  return (await gajaeCodeUpdateChannel(env)) === 'nightly' ? 'nightly' : 'latest'
}

/** The startup model or profile, before falling back to GJC's configured role selectors. */
export async function readGajaeCodeConfiguredModel(
  env: Readonly<Record<string, string | undefined>>,
  homePath: string,
  platform: NodeJS.Platform = process.platform,
  preserveActiveProfile = false
): Promise<string | undefined> {
  const pathApi = platform === 'win32' ? win32 : posix
  const agentHome = resolveGajaeCodeHomeForEnv(env, homePath, platform)
  const config = await readYamlRecord(pathApi.join(agentHome, 'config.yml'))
  const profile = isRecord(config?.modelProfile) ? config.modelProfile.default : undefined
  // ACP exposes the active profile as a logical selector; setting its concrete role would clear it.
  if (preserveActiveProfile && typeof profile === 'string' && profile.trim()) {
    return undefined
  }
  const models = await readYamlRecord(pathApi.join(agentHome, 'models.yml'))
  if (typeof profile === 'string' && profile.trim()) {
    const entry = isRecord(models?.profiles) ? models.profiles[profile] : undefined
    const roles = isRecord(entry) ? entry.model_mapping : undefined
    // GJC resolves built-in and signed-registry profiles itself and exposes their logical IDs over ACP.
    return isRecord(roles)
      ? (firstModelFromRole(roles.default) ?? `gajae-code/${profile}`)
      : `gajae-code/${profile}`
  }
  return defaultRole(models?.modelBindings) ?? defaultRole(config)
}
