import { lstat, readdir, readFile, realpath, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { AgentHookInstallStatus } from '../../shared/agent-hook-listener/configuration/agent-hook-types'
import { withRollingBackup } from '../agent-hooks/installation/hook-removal-paths'
import { writeHooksJsonAsync } from '../agent-hooks/installation/configuration/hooks-json-write-async'
import type { ManagedAgentHookRemovalOptions } from '../agent-hooks/installation/managed-agent-hook-registry'
import {
  getConfigEnablement,
  parseHermesConfig,
  removeOrcaStatusContent
} from './hermes-config-yaml'
import {
  getConfigPath,
  getInitPath,
  getManifestPath,
  getPluginDir,
  isNoEntryError
} from './hermes-home-filesystem'
import { HERMES_PLUGIN_MARKER } from './hermes-managed-plugin-source'

type Target = { home: string; configPath: string; pluginDir: string }
type Approval = ManagedAgentHookRemovalOptions['assertApprovedPaths']

function missingOnly(error: unknown): null {
  if (isNoEntryError(error)) {
    return null
  }
  throw error
}

// ENOENT can mean a dangling link or a failed child lookup during readdir.
async function missingDirectory(error: unknown, ...paths: string[]): Promise<null> {
  if (isNoEntryError(error)) {
    for (const path of paths) {
      const entry = await lstat(path).catch(missingOnly)
      if (!entry) {
        return null
      }
      if (entry.isSymbolicLink()) {
        await realpath(path)
      }
    }
  }
  throw error
}

async function readTarget(home: string, pluginDir: string): Promise<Target | null> {
  const plugin = getPluginDir(home)
  let managed = true
  const errors: string[] = []
  for (const file of [getManifestPath(pluginDir), getInitPath(pluginDir)]) {
    try {
      const marker = await readFile(file, 'utf8').catch(missingOnly)
      if (!marker?.includes(HERMES_PLUGIN_MARKER)) {
        managed = false
      }
    } catch (error) {
      errors.push(describeError(file, error))
    }
  }
  if (errors.length) {
    throw new Error(errors.join('\n'))
  }
  if (!managed) {
    return null
  }
  // Never turn removal of a directory link into recursive deletion of its destination.
  if ((await lstat(plugin)).isSymbolicLink()) {
    throw new Error(`Refusing to remove a linked Hermes plugin directory: ${plugin}`)
  }
  const config = getConfigPath(home)
  const configPath = (await lstat(config).catch(missingOnly))
    ? await realpath(config)
    : getConfigPath(await realpath(home))
  return { home, configPath, pluginDir }
}

function describeError(path: string, error: unknown): string {
  return `${path}: ${error instanceof Error ? error.message : String(error)}`
}

async function inventory(roots: readonly string[]) {
  const errors: string[] = []
  let discoveryComplete = true
  const homes = new Set(roots)
  for (const root of roots) {
    const profiles = join(root, 'profiles')
    try {
      const entries = await readdir(profiles, { withFileTypes: true }).catch((error) =>
        missingDirectory(error, root, profiles)
      )
      for (const entry of entries ?? []) {
        if (entry.isDirectory() || entry.isSymbolicLink()) {
          homes.add(join(profiles, entry.name))
        }
      }
    } catch (error) {
      discoveryComplete = false
      errors.push(describeError(profiles, error))
    }
  }
  const targets: Target[] = []
  const blocked = new Set<string>()
  for (const home of homes) {
    let pluginDir: string | null = null
    try {
      const plugin = getPluginDir(home)
      pluginDir = await realpath(plugin).catch((error) =>
        missingDirectory(error, home, dirname(plugin), plugin)
      )
      if (!pluginDir) {
        continue
      }
      const target = await readTarget(home, pluginDir)
      if (target) {
        targets.push(target)
      }
    } catch (error) {
      if (pluginDir) {
        blocked.add(pluginDir)
      } else {
        discoveryComplete = false
      }
      errors.push(describeError(home, error))
    }
  }
  const paths = [
    ...new Set(
      targets.flatMap(({ configPath, pluginDir }) => [...withRollingBackup(configPath), pluginDir])
    )
  ]
  return { targets, paths, errors, blocked, discoveryComplete }
}

function status(paths: string[], errors: string[], present: boolean): AgentHookInstallStatus {
  return {
    agent: 'hermes',
    state: errors.length
      ? present
        ? 'partial'
        : 'error'
      : present
        ? 'installed'
        : 'not_installed',
    configPath: paths[0] ?? '',
    additionalConfigPaths: paths.slice(1),
    managedHooksPresent: present,
    detail: errors.length ? errors.join('\n') : null
  }
}

export async function inspectHermesRemoval(
  roots: readonly string[]
): Promise<AgentHookInstallStatus> {
  const { paths, errors } = await inventory(roots)
  return status(paths, errors, paths.length > 0)
}

async function verifyTarget(target: Target, approve: Approval): Promise<void> {
  const pluginDir = await realpath(getPluginDir(target.home))
  const current = await readTarget(target.home, pluginDir)
  if (current) {
    approve?.('hermes', [...withRollingBackup(current.configPath), current.pluginDir])
  }
  if (current?.configPath !== target.configPath || current.pluginDir !== target.pluginDir) {
    throw new Error('The Hermes plugin changed during removal.')
  }
}

async function disablePlugin(target: Target, approve: Approval): Promise<void> {
  const { configPath } = target
  const raw = await readFile(configPath, 'utf8').catch(missingOnly)
  const next = removeOrcaStatusContent(raw)
  if (next.content === null) {
    throw new Error(next.detail ?? 'Could not update Hermes config.yaml')
  }
  if (next.content !== (raw ?? '')) {
    await verifyTarget(target, approve)
    await writeHooksJsonAsync(configPath, {}, { serialized: next.content, expectedRaw: raw })
  }
}

export async function removeHermesHooks(
  roots: readonly string[],
  approve: Approval
): Promise<AgentHookInstallStatus> {
  const { targets, paths, errors, blocked, discoveryComplete } = await inventory(roots)
  approve?.('hermes', paths)
  // Profiles can share a plugins directory while keeping independent config files.
  for (const [pluginDir, group] of Map.groupBy(targets, (target) => target.pluginDir)) {
    for (const target of group) {
      try {
        await disablePlugin(target, approve)
      } catch (error) {
        blocked.add(pluginDir)
        errors.push(describeError(target.configPath, error))
      }
    }
    // An unresolved profile could share any directory. Keep its markers for the next inventory.
    if (!discoveryComplete || blocked.has(pluginDir)) {
      continue
    }
    try {
      for (const target of group) {
        await verifyTarget(target, approve)
        const checked = parseHermesConfig(
          await readFile(target.configPath, 'utf8').catch(missingOnly)
        )
        const plugins =
          checked.ok && checked.config.plugins != null ? getConfigEnablement(checked.config) : null
        if (!checked.ok || plugins?.enabled || plugins?.detail) {
          throw new Error(`Could not verify Hermes plugin disablement in ${target.configPath}`)
        }
      }
      await rm(pluginDir, { recursive: true, force: true })
      if (await lstat(pluginDir).catch(missingOnly)) {
        throw new Error('The Hermes plugin is still present.')
      }
    } catch (error) {
      errors.push(describeError(pluginDir, error))
    }
  }
  return status(paths, errors, false)
}
