import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { type ConfigParseResult, type HermesConfig, parseHermesConfig } from './hermes-config-yaml'
import { resolveHooksJsonWritePath } from '../agent-hooks/installation/configuration/hook-config-write-path'
import { writeHooksJson } from '../agent-hooks/installation/configuration/hooks-json-write'
import {
  HERMES_PLUGIN_MARKER,
  HERMES_PLUGIN_NAME,
  getPluginInitSource,
  getPluginManifest
} from './hermes-managed-plugin-source'

export function getConfigPath(home: string): string {
  return join(home, 'config.yaml')
}

export function getPluginDir(home: string): string {
  return join(home, 'plugins', HERMES_PLUGIN_NAME)
}

/** Each root and its named profiles (`hermes -p <name>`) that carry an Orca-managed copy of the
 *  plugin, plus the existing `wanted` homes while they carry no copy of their own. */
export function listManagedProfileHomes(
  roots: readonly string[],
  wanted: ReadonlySet<string>,
  strict = false
): string[] {
  const homes = new Set([
    ...roots.flatMap((root) => {
      const profilesDir = join(root, 'profiles')
      try {
        return [
          root,
          ...readdirSync(profilesDir, { withFileTypes: true })
            .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
            .map((entry) => join(profilesDir, entry.name))
        ]
      } catch (error) {
        if (strict && !isNoEntryError(error)) {
          throw error
        }
        return [root]
      }
    }),
    ...wanted
  ])
  // A HERMES_HOME pinned to a missing folder must not get a Hermes home created there.
  return [...homes].filter((home) => {
    const files = getPluginFilesState(getPluginDir(home))
    if (strict && files.error) {
      throw new Error(files.detail ?? 'Could not inspect Hermes plugin files.')
    }
    return files.managed || (wanted.has(home) && !files.present && existsSync(home))
  })
}

export async function listManagedHermesRemovalPaths(roots: readonly string[]): Promise<string[]> {
  const paths: string[] = []
  for (const root of roots) {
    const profiles = join(root, 'profiles')
    const entries = await readdir(profiles, { withFileTypes: true }).catch((error: unknown) => {
      if (!isNoEntryError(error)) {
        throw error
      }
      return []
    })
    for (const home of [
      root,
      ...entries
        .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
        .map((entry) => join(profiles, entry.name))
    ]) {
      const dir = getPluginDir(home)
      const files = [getManifestPath(dir), getInitPath(dir)]
      const contents = await Promise.all(
        files.map((path) =>
          readFile(path, 'utf8').catch((error: unknown) => {
            if (!isNoEntryError(error)) {
              throw error
            }
            return ''
          })
        )
      )
      if (contents.every((text) => text.includes(HERMES_PLUGIN_MARKER))) {
        paths.push(getConfigPath(home), dir)
      }
    }
  }
  return paths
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

export function getPluginFilesState(pluginDir: string): {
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

export function writePluginFiles(pluginDir: string): void {
  const state = getPluginFilesState(pluginDir)
  if (state.unmanaged || state.error) {
    throw new Error(state.detail ?? UNMANAGED_HERMES_PLUGIN_DETAIL)
  }
  mkdirSync(pluginDir, { recursive: true })
  writeFileSync(getManifestPath(pluginDir), getPluginManifest(), 'utf-8')
  writeFileSync(getInitPath(pluginDir), getPluginInitSource(), 'utf-8')
}
