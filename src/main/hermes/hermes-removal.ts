import { lstat, readdir, readFile, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { AgentHookInstallStatus } from '../../shared/agent-hook-listener/configuration/agent-hook-types'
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

async function readTarget(home: string): Promise<Target | null> {
  const plugin = getPluginDir(home)
  const pluginDir = await realpath(plugin).catch(missingOnly)
  if (!pluginDir) {
    return null
  }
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
  const homes = new Set(roots)
  for (const root of roots) {
    const profiles = join(root, 'profiles')
    try {
      for (const entry of await readdir(profiles, { withFileTypes: true })) {
        if (entry.isDirectory() || entry.isSymbolicLink()) {
          homes.add(join(profiles, entry.name))
        }
      }
    } catch (error) {
      if (!isNoEntryError(error)) {
        errors.push(describeError(profiles, error))
      }
    }
  }
  const targets: Target[] = []
  for (const home of homes) {
    try {
      const target = await readTarget(home)
      if (target) {
        targets.push(target)
      }
    } catch (error) {
      errors.push(describeError(home, error))
    }
  }
  const paths = [
    ...new Set(targets.flatMap(({ configPath, pluginDir }) => [configPath, pluginDir]))
  ]
  return { targets, paths, errors }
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
  const current = await readTarget(target.home)
  if (current) {
    approve?.('hermes', [current.configPath, current.pluginDir])
  }
  if (current?.configPath !== target.configPath || current.pluginDir !== target.pluginDir) {
    throw new Error('The Hermes plugin changed during removal.')
  }
}

export async function removeHermesHooks(
  roots: readonly string[],
  approve: Approval
): Promise<AgentHookInstallStatus> {
  const { targets, paths, errors } = await inventory(roots)
  approve?.('hermes', paths)
  for (const target of targets) {
    const { configPath, pluginDir } = target
    try {
      const raw = await readFile(configPath, 'utf8').catch(missingOnly)
      const next = removeOrcaStatusContent(raw)
      if (next.content === null) {
        throw new Error(next.detail ?? 'Could not update Hermes config.yaml')
      }
      if (next.content !== (raw ?? '')) {
        await verifyTarget(target, approve)
        await writeHooksJsonAsync(configPath, {}, { serialized: next.content, expectedRaw: raw })
      }
      const checked = parseHermesConfig(await readFile(configPath, 'utf8').catch(missingOnly))
      if (!checked.ok || getConfigEnablement(checked.config).enabled) {
        throw new Error('Could not verify Hermes plugin disablement.')
      }
      await verifyTarget(target, approve)
      await rm(pluginDir, { recursive: true, force: true })
      if (await lstat(pluginDir).catch(missingOnly)) {
        throw new Error('The Hermes plugin is still present.')
      }
    } catch (error) {
      errors.push(describeError(configPath, error))
    }
  }
  return status(paths, errors, false)
}
