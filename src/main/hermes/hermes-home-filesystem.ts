import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { writeFileAtomically } from '../filesystem/atomic-file-publication'
import { type ConfigParseResult, type HermesConfig, parseHermesConfig } from './hermes-config-yaml'
import { getHermesHome } from './hermes-default-home'
import { resolveHooksJsonWritePath } from '../agent-hooks/installation/configuration/hook-config-write-path'
import { writeHooksJson } from '../agent-hooks/installation/configuration/hooks-json-write'
import {
  HERMES_PLUGIN_MARKER,
  HERMES_PLUGIN_NAME,
  getPluginInitSource,
  getPluginManifest
} from './hermes-managed-plugin-source'
import { errorMessage } from '../../shared/errors/error-message'

export function getConfigPath(home = getHermesHome()): string {
  return join(home, 'config.yaml')
}

export function getPluginDir(home = getHermesHome()): string {
  return join(home, 'plugins', HERMES_PLUGIN_NAME)
}

/** Each root and its named profiles (`hermes -p <name>`) that carry an Orca-managed copy of the
 *  plugin, plus the existing `wanted` homes while they carry no copy of their own. */
export function listManagedProfileHomes(
  roots: readonly string[],
  wanted: ReadonlySet<string>
): string[] {
  const homes = new Set([
    ...roots.flatMap((root) => {
      const profilesDir = join(root, 'profiles')
      try {
        return [root, ...readdirSync(profilesDir).map((name) => join(profilesDir, name))]
      } catch {
        return [root]
      }
    }),
    ...wanted
  ])
  // A HERMES_HOME pinned to a missing folder must not get a Hermes home created there.
  return [...homes].filter((home) => {
    const files = getPluginFilesState(getPluginDir(home))
    return files.managed || (wanted.has(home) && !files.present && existsSync(home))
  })
}

function getManifestPath(pluginDir: string): string {
  return join(pluginDir, 'plugin.yaml')
}

function getInitPath(pluginDir: string): string {
  return join(pluginDir, '__init__.py')
}

type ConfigFileReadResult =
  | { ok: true; config: HermesConfig; content: string }
  | Extract<ConfigParseResult, { ok: false }>

export function readConfigFile(configPath: string): ConfigFileReadResult {
  const readPath = resolveHooksJsonWritePath(configPath)
  const content = existsSync(readPath) ? readFileSync(readPath, 'utf-8') : ''
  const parsed = parseHermesConfig(content)
  return parsed.ok ? { ...parsed, content } : parsed
}

export function writeConfigFile(configPath: string, content: string): void {
  writeHooksJson(configPath, {}, { serialized: content, preserveMode: true, defaultMode: 0o600 })
}

export const UNMANAGED_HERMES_PLUGIN_DETAIL =
  'Hermes orca-status plugin exists but is not Orca-managed'

function isNoEntryError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

export function getPluginFilesState(pluginDir = getPluginDir()): {
  present: boolean
  managed: boolean
  unmanaged: boolean
  error: boolean
  detail: string | null
  contents: ReadonlyMap<string, string>
} {
  const contents = new Map<string, string>()
  let managedCount = 0
  let hasUnmanaged = false
  for (const filePath of [getManifestPath(pluginDir), getInitPath(pluginDir)]) {
    try {
      const content = readFileSync(filePath, 'utf-8')
      contents.set(filePath, content)
      if (content.includes(HERMES_PLUGIN_MARKER)) {
        managedCount += 1
      } else {
        hasUnmanaged = true
      }
    } catch (error) {
      if (!isNoEntryError(error)) {
        return {
          present: true,
          managed: false,
          unmanaged: false,
          error: true,
          detail: errorMessage(error),
          contents
        }
      }
    }
  }
  if (hasUnmanaged) {
    return {
      present: true,
      managed: false,
      unmanaged: true,
      error: false,
      detail: UNMANAGED_HERMES_PLUGIN_DETAIL,
      contents
    }
  }
  if (managedCount === 2) {
    return { present: true, managed: true, unmanaged: false, error: false, detail: null, contents }
  }
  return {
    present: false,
    managed: false,
    unmanaged: false,
    error: false,
    detail: 'Managed Hermes plugin files are missing',
    contents
  }
}

export function writePluginFiles(pluginDir = getPluginDir()): void {
  const state = getPluginFilesState(pluginDir)
  if (state.unmanaged || state.error) {
    throw new Error(state.detail ?? UNMANAGED_HERMES_PLUGIN_DETAIL)
  }
  mkdirSync(pluginDir, { recursive: true })
  for (const [filePath, contents] of [
    [getManifestPath(pluginDir), getPluginManifest()],
    [getInitPath(pluginDir), getPluginInitSource()]
  ] as const) {
    if (state.contents.get(filePath) === contents) {
      continue
    }
    // Replaced whole, so a gateway loading the plugin never reads a half-written file.
    const existing = statSync(filePath, { throwIfNoEntry: false })
    writeFileAtomically(filePath, contents, existing ? { mode: existing.mode & 0o777 } : undefined)
  }
}
