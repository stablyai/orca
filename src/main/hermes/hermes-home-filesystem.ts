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
  HERMES_CHAT_PLUGIN_NAME,
  type HermesPlugin,
  getPluginInitSource,
  getPluginManifest
} from './hermes-managed-plugin-source'
import { isFileMissing } from '../../shared/errors/errno-code'
import { errorMessage } from '../../shared/errors/error-message'

export function getConfigPath(home = getHermesHome()): string {
  return join(home, 'config.yaml')
}

export function getPluginDir(
  home = getHermesHome(),
  plugin: HermesPlugin = HERMES_PLUGIN_NAME
): string {
  return join(home, 'plugins', plugin)
}

// Only removal needs to look beyond the profile being launched.
export function listManagedProfileHomes(roots: readonly string[]): string[] {
  const homes = new Set<string>()
  for (const root of roots) {
    homes.add(root)
    const profiles = join(root, 'profiles')
    try {
      for (const name of readdirSync(profiles)) {
        homes.add(join(profiles, name))
      }
    } catch {
      // Named profiles are optional.
    }
  }
  return [...homes].filter(
    (home) =>
      getPluginFilesState(getPluginDir(home)).managed ||
      getPluginFilesState(getPluginDir(home, HERMES_CHAT_PLUGIN_NAME)).managed
  )
}

function getManifestPath(pluginDir: string): string {
  return join(pluginDir, 'plugin.yaml')
}

function getInitPath(pluginDir: string): string {
  return join(pluginDir, '__init__.py')
}

type ConfigFileReadResult =
  | { ok: true; config: HermesConfig; content: string | null }
  | Extract<ConfigParseResult, { ok: false }>

export function readConfigFile(configPath: string): ConfigFileReadResult {
  const readPath = resolveHooksJsonWritePath(configPath)
  const content = existsSync(readPath) ? readFileSync(readPath, 'utf-8') : null
  const parsed = parseHermesConfig(content)
  return parsed.ok ? { ...parsed, content } : parsed
}

export function writeConfigFile(configPath: string, before: string | null, content: string): void {
  if ((before ?? '') === content) {
    return
  }
  if (
    !writeHooksJson(
      configPath,
      {},
      { serialized: content, computedFrom: before, preserveMode: true, defaultMode: 0o600 }
    )
  ) {
    throw new Error(`Hermes config changed during setup: ${configPath}`)
  }
}

export const UNMANAGED_HERMES_PLUGIN_DETAIL =
  'Hermes orca-status plugin exists but is not Orca-managed'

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
      if (!isFileMissing(error)) {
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

export function writePluginFiles(
  pluginDir = getPluginDir(),
  plugin: HermesPlugin = HERMES_PLUGIN_NAME
): void {
  const state = getPluginFilesState(pluginDir)
  if (state.unmanaged || state.error) {
    throw new Error(state.detail ?? UNMANAGED_HERMES_PLUGIN_DETAIL)
  }
  mkdirSync(pluginDir, { recursive: true })
  for (const [filePath, contents] of [
    [getManifestPath(pluginDir), getPluginManifest(plugin)],
    [getInitPath(pluginDir), getPluginInitSource(plugin)]
  ] as const) {
    if (state.contents.get(filePath) === contents) {
      continue
    }
    // Replaced whole, so a gateway loading the plugin never reads a half-written file.
    const existing = statSync(filePath, { throwIfNoEntry: false })
    writeFileAtomically(filePath, contents, existing ? { mode: existing.mode & 0o777 } : undefined)
  }
}
