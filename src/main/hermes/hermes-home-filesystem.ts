import { mkdir, readdir, readFile, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { readTextFileWithWindowsRetryAsync } from '#shared/file-write/windows-retry-file-operations'

import { writePluginFileAtomically } from '../plugins/installation/plugin-atomic-file-write'
import {
  type ConfigParseResult,
  type HermesConfig,
  getConfigEnablement,
  parseHermesConfig
} from './hermes-config-yaml'
import {
  resolveLinkedWritePath,
  writeHooksJsonAsync
} from '../agent-hooks/installation/configuration/hooks-json-write-async'
import {
  HERMES_PLUGIN_MARKER,
  HERMES_PLUGIN_NAME,
  type HermesPlugin,
  getPluginInitSource,
  getPluginManifest
} from './hermes-managed-plugin-source'
import { isFileMissing } from '../../shared/errors/errno-code'
import { errorMessage } from '../../shared/errors/error-message'
import { readEnvironmentVariable } from '#shared/shell/launch/environment-overlay'
import { resolveDefaultHermesHomeAsync } from './hermes-default-home'

export async function getHermesHomeAsync(): Promise<string> {
  const explicit = readEnvironmentVariable(process.env, 'HERMES_HOME')?.trim()
  return (
    explicit ||
    resolveDefaultHermesHomeAsync({
      directoryExists: async (candidate) => {
        try {
          return (await stat(candidate)).isDirectory()
        } catch (error) {
          if (isFileMissing(error)) {
            return false
          }
          throw error
        }
      }
    })
  )
}

export function getConfigPath(home: string): string {
  return join(home, 'config.yaml')
}

export function getPluginDir(home: string, plugin: HermesPlugin = HERMES_PLUGIN_NAME): string {
  return join(home, 'plugins', plugin)
}

// The per-agent status and removal controls span all profiles.
export async function listHermesProfileHomes(roots: readonly string[]): Promise<string[]> {
  const homes = new Set<string>()
  for (const root of roots) {
    homes.add(root)
    const profiles = join(root, 'profiles')
    try {
      for (const entry of await readdir(profiles, { withFileTypes: true })) {
        if (entry.name.startsWith('.')) {
          continue
        }
        const home = join(profiles, entry.name)
        if (
          entry.isDirectory() ||
          (entry.isSymbolicLink() && (await stat(home).catch(() => null))?.isDirectory())
        ) {
          homes.add(home)
        }
      }
    } catch {
      // Named profiles are optional.
    }
  }
  return [...homes]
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

async function readOptionalFile(file: string): Promise<string | null> {
  try {
    return await readFile(file, 'utf-8')
  } catch (error) {
    if (isFileMissing(error)) {
      return null
    }
    throw error
  }
}

export async function readConfigFile(configPath: string): Promise<ConfigFileReadResult> {
  const content = await readOptionalFile(await resolveLinkedWritePath(configPath))
  const parsed = parseHermesConfig(content)
  return parsed.ok ? { ...parsed, content } : parsed
}

/** Caller holds the profile's config lock through file creation, publication and cleanup. */
export async function writePluginConfig(
  configPath: string,
  before: string | null,
  content: string,
  install?: { plugin: HermesPlugin; shouldContinue?: () => boolean }
): Promise<boolean> {
  const shouldContinue = install?.shouldContinue
  if (shouldContinue?.() === false) {
    return false
  }
  const created = new Map<string, string>()
  let saved = false
  try {
    if (install) {
      await writePluginFiles(
        getPluginDir(dirname(configPath), install.plugin),
        install.plugin,
        created
      )
    }
    saved =
      (before ?? '') === content
        ? shouldContinue?.() !== false
        : await writeHooksJsonAsync(
            configPath,
            {},
            { serialized: content, expectedRaw: before, shouldContinue }
          )
    return saved
  } finally {
    if (!saved && install && created.size) {
      // A concurrent edit may have registered this plugin while Orca was staging it.
      const current = await readConfigFile(configPath).catch(() => null)
      if (
        !current?.ok ||
        current.content === before ||
        !getConfigEnablement(current.config, install.plugin).enabled
      ) {
        await removeStagedPluginFiles(created)
      }
    }
  }
}

async function removeStagedPluginFiles(created: ReadonlyMap<string, string>): Promise<void> {
  for (const [file, contents] of created) {
    try {
      if ((await readTextFileWithWindowsRetryAsync(file)) === contents) {
        await rm(file, { force: true })
      }
    } catch (error) {
      if (!isFileMissing(error)) {
        console.warn(`[hermes] could not remove staged file ${file}:`, error)
      }
    }
  }
}

export const UNMANAGED_HERMES_PLUGIN_DETAIL =
  'Hermes orca-status plugin exists but is not Orca-managed'

export async function getPluginFilesState(pluginDir: string): Promise<{
  present: boolean
  managed: boolean
  unmanaged: boolean
  error: boolean
  detail: string | null
  contents: ReadonlyMap<string, string>
}> {
  const contents = new Map<string, string>()
  let managedCount = 0
  let hasUnmanaged = false
  for (const filePath of [getManifestPath(pluginDir), getInitPath(pluginDir)]) {
    try {
      const content = await readFile(filePath, 'utf-8')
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

export async function writePluginFiles(
  pluginDir: string,
  plugin: HermesPlugin = HERMES_PLUGIN_NAME,
  created?: Map<string, string>
): Promise<void> {
  const state = await getPluginFilesState(pluginDir)
  if (state.unmanaged || state.error) {
    throw new Error(state.detail ?? UNMANAGED_HERMES_PLUGIN_DETAIL)
  }
  await mkdir(pluginDir, { recursive: true })
  for (const [filePath, contents] of [
    [getManifestPath(pluginDir), getPluginManifest(plugin)],
    [getInitPath(pluginDir), getPluginInitSource(plugin)]
  ] as const) {
    if (state.contents.get(filePath) === contents) {
      continue
    }
    const previous = state.contents.get(filePath)
    const mode = previous === undefined ? undefined : (await stat(filePath)).mode & 0o777
    await writePluginFileAtomically(filePath, contents, {
      mode,
      isCurrent: async () => {
        if ((await readOptionalFile(filePath)) !== (previous ?? null)) {
          throw new Error(`Hermes plugin changed during setup: ${filePath}`)
        }
        return true
      }
    })
    if (previous === undefined) {
      created?.set(filePath, contents)
    }
  }
}
