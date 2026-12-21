import { unlinkSync } from 'node:fs'
import type { SFTPWrapper } from 'ssh2'
import type {
  AgentHookInstallState,
  AgentHookInstallStatus
} from '../../shared/agent-hook-listener/configuration/agent-hook-types'
import {
  parseHooksJsonText,
  readHooksJsonWithRaw
} from '../agent-hooks/installation/configuration/hooks-json-read'
import { writeHooksJson } from '../agent-hooks/installation/configuration/hooks-json-write'
import { readTextFileRemote } from '../agent-hooks/installation/remote/hook-text-files-remote'
import { writeHooksJsonRemote } from '../agent-hooks/installation/configuration/hooks-json-remote'
import {
  buildKiroStandaloneHooksFile,
  getKiroStandaloneHooksFileConflict,
  getKiroStandaloneHooksFilePath,
  KIRO_STANDALONE_HOOK_TRIGGERS,
  readManagedKiroStandaloneTriggers,
  removeManagedKiroStandaloneHooks
} from './standalone-hook-settings'

function standaloneStatus(
  configPath: string,
  state: AgentHookInstallState,
  detail: string | null,
  managedHooksPresent = false
): AgentHookInstallStatus {
  return { agent: 'kiro', state, configPath, managedHooksPresent, detail }
}

function getExistingFileStatus(
  configPath: string,
  file: Record<string, unknown> | null
): AgentHookInstallStatus {
  if (!file) {
    return standaloneStatus(configPath, 'error', 'Could not parse the Quibo Kiro hooks file')
  }
  const conflict = getKiroStandaloneHooksFileConflict(file)
  if (conflict) {
    return standaloneStatus(
      configPath,
      'error',
      `Left the Kiro hooks file at Quibo's path untouched: ${conflict}`,
      readManagedKiroStandaloneTriggers(file).size > 0
    )
  }
  const active = readManagedKiroStandaloneTriggers(file, { activeOnly: true })
  const missing = KIRO_STANDALONE_HOOK_TRIGGERS.filter((trigger) => !active.has(trigger))
  return missing.length === 0
    ? standaloneStatus(configPath, 'installed', null, true)
    : standaloneStatus(configPath, 'partial', `events: ${missing.join(', ')}`, true)
}

function buildStandaloneHooksStatus(
  configPath: string,
  raw: string | null,
  config: Record<string, unknown> | null
): AgentHookInstallStatus {
  if (raw === null) {
    return config
      ? standaloneStatus(configPath, 'not_installed', null)
      : standaloneStatus(configPath, 'error', 'Could not read the Quibo Kiro hooks file')
  }
  return getExistingFileStatus(configPath, config)
}

export function getKiroStandaloneHooksStatus(): AgentHookInstallStatus {
  const configPath = getKiroStandaloneHooksFilePath()
  const { raw, config } = readHooksJsonWithRaw(configPath)
  return buildStandaloneHooksStatus(configPath, raw, config)
}

export function installKiroStandaloneHooks(command: string): AgentHookInstallStatus {
  const configPath = getKiroStandaloneHooksFilePath()
  const { raw, config } = readHooksJsonWithRaw(configPath)
  // A file someone else wrote at Orca's name keeps its hooks.
  if (config && (raw === null || getKiroStandaloneHooksFileConflict(config) === null)) {
    const next = buildKiroStandaloneHooksFile(command)
    writeHooksJson(configPath, next)
    return getExistingFileStatus(configPath, next)
  }
  return buildStandaloneHooksStatus(configPath, raw, config)
}

export async function installKiroStandaloneHooksRemote(
  sftp: SFTPWrapper,
  configPath: string,
  command: string
): Promise<AgentHookInstallStatus> {
  try {
    const body = await readTextFileRemote(sftp, configPath)
    if (body !== null) {
      const existing = getExistingFileStatus(configPath, parseHooksJsonText(body))
      if (existing.state === 'error') {
        return existing
      }
    }
    await writeHooksJsonRemote(sftp, configPath, buildKiroStandaloneHooksFile(command))
    return standaloneStatus(configPath, 'installed', null, true)
  } catch (err) {
    return standaloneStatus(configPath, 'error', err instanceof Error ? err.message : String(err))
  }
}

export function removeKiroStandaloneHooks(): AgentHookInstallStatus {
  const configPath = getKiroStandaloneHooksFilePath()
  const { config } = readHooksJsonWithRaw(configPath)
  if (config && readManagedKiroStandaloneTriggers(config).size > 0) {
    if (getKiroStandaloneHooksFileConflict(config) === null) {
      unlinkSync(configPath)
    } else {
      writeHooksJson(configPath, removeManagedKiroStandaloneHooks(config))
    }
  }
  return getKiroStandaloneHooksStatus()
}

export function appendKiroStatusDetail(detail: string | null, extra: string): string {
  return detail ? `${detail}; ${extra}` : extra
}

/** Agent-config status stays primary; the V3 file adds coverage, its path, or its problem. */
export function withKiroStandaloneHooksStatus(
  primary: AgentHookInstallStatus,
  standalone: AgentHookInstallStatus
): AgentHookInstallStatus {
  const standaloneIncomplete = standalone.state === 'partial' || standalone.state === 'error'
  const state: AgentHookInstallState =
    (primary.state === 'not_installed' && standalone.managedHooksPresent) ||
    (primary.state === 'installed' && standaloneIncomplete)
      ? 'partial'
      : primary.state
  return {
    ...primary,
    state,
    managedHooksPresent: primary.managedHooksPresent || standalone.managedHooksPresent,
    ...(standalone.managedHooksPresent ? { additionalConfigPaths: [standalone.configPath] } : {}),
    detail: standaloneIncomplete
      ? appendKiroStatusDetail(primary.detail, `${standalone.configPath}: ${standalone.detail}`)
      : primary.detail
  }
}
