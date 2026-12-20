import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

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

export function getConfigPath(home = getHermesHome()): string {
  return join(home, 'config.yaml')
}

export function getPluginDir(home = getHermesHome()): string {
  return join(home, 'plugins', HERMES_PLUGIN_NAME)
}

/** Each root and its named profiles (`hermes -p <name>`) that carry an Orca-managed copy of the
 *  plugin, plus the existing `wanted` homes while they carry no copy of their own. Discovery and
 *  marker-read failures are returned, not swallowed: a profile that could not be inspected may
 *  still carry a managed copy, so callers must not treat it as absent. A missing profiles dir
 *  (ENOENT) is genuinely absent and non-fatal. */
export function listManagedProfileHomes(
  roots: readonly string[],
  wanted: ReadonlySet<string>
): { homes: string[]; failures: string[] } {
  const failures: string[] = []
  const candidates = new Set<string>()
  for (const root of roots) {
    candidates.add(root)
    const profilesDir = join(root, 'profiles')
    try {
      for (const name of readdirSync(profilesDir)) {
        candidates.add(join(profilesDir, name))
      }
    } catch (error) {
      if (!isNoEntryError(error)) {
        failures.push(
          `Could not list Hermes profiles in ${profilesDir}: ${error instanceof Error ? error.message : String(error)}`
        )
      }
    }
  }
  for (const home of wanted) {
    candidates.add(home)
  }
  const homes: string[] = []
  for (const home of candidates) {
    const files = getPluginFilesState(getPluginDir(home))
    if (files.error) {
      // A stray non-directory entry (or a missing wanted home) has no plugin to manage; a real
      // home whose marker files cannot be read may carry one, so report it instead of skipping.
      // A home that cannot be inspected at all (stat fails for a reason other than missing)
      // may also be such a home, so report that too instead of dropping it silently.
      const inspection = inspectDirectory(home)
      if (inspection.failure) {
        failures.push(`Could not inspect Hermes home ${home}: ${inspection.failure}`)
      } else if (inspection.isDirectory) {
        failures.push(
          `Could not read Hermes plugin files for profile ${home}: ${files.detail ?? 'unknown error'}`
        )
      }
      continue
    }
    // A HERMES_HOME pinned to a missing folder must not get a Hermes home created there.
    if (files.managed || (wanted.has(home) && !files.present && existsSync(home))) {
      homes.push(home)
    }
  }
  return { homes, failures }
}

function inspectDirectory(path: string): { isDirectory: boolean; failure: string | null } {
  try {
    return { isDirectory: statSync(path).isDirectory(), failure: null }
  } catch (error) {
    const missing =
      isNoEntryError(error) ||
      (error instanceof Error && 'code' in error && error.code === 'ENOTDIR')
    return {
      isDirectory: false,
      failure: missing ? null : error instanceof Error ? error.message : String(error)
    }
  }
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
} {
  let managedCount = 0
  let hasUnmanaged = false
  for (const filePath of [getManifestPath(pluginDir), getInitPath(pluginDir)]) {
    try {
      const content = readFileSync(filePath, 'utf-8')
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
          detail: error instanceof Error ? error.message : String(error)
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
      detail: UNMANAGED_HERMES_PLUGIN_DETAIL
    }
  }
  if (managedCount === 2) {
    return { present: true, managed: true, unmanaged: false, error: false, detail: null }
  }
  return {
    present: false,
    managed: false,
    unmanaged: false,
    error: false,
    detail: 'Managed Hermes plugin files are missing'
  }
}

export function writePluginFiles(pluginDir = getPluginDir()): void {
  const state = getPluginFilesState(pluginDir)
  if (state.unmanaged || state.error) {
    throw new Error(state.detail ?? UNMANAGED_HERMES_PLUGIN_DETAIL)
  }
  mkdirSync(pluginDir, { recursive: true })
  writeFileSync(getManifestPath(pluginDir), getPluginManifest(), 'utf-8')
  writeFileSync(getInitPath(pluginDir), getPluginInitSource(), 'utf-8')
}
