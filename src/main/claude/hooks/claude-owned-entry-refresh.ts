import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { listClaudeProfileHomesAsync } from '../../claude-accounts/profiles/claude-profile-homes'
import {
  createManagedCommandMatcher,
  type ManagedCommandPredicate
} from '../../agent-hooks/installation/commands/managed-hook-command-matching'
import type {
  HookCommandConfig,
  HooksConfig
} from '../../agent-hooks/installation/configuration/hook-config-schema'
import { isPlainObject } from '../../agent-hooks/installation/configuration/hooks-json-read'
import {
  refreshOwnedHookEntriesInFile,
  replaceHookInvocation
} from '../../agent-hooks/installation/configuration/refresh-owned-hook-entries'
import type { ManagedAgentHookScriptRefreshOptions } from '../../agent-hooks/installation/managed-agent-hook-registry'
import { refreshManagedScriptIfPresent } from '../../agent-hooks/installation/scripts/managed-hook-script-refresh'
import { refreshClaudeAgentView } from '../agent-view/agent-view-install'
import { withClaudeAsyncPermissionRequest } from './claude-async-permission-request'
import { getInstalledManagedEventHookForms, getManagedEventHook } from './claude-managed-event-hook'
import {
  getConfigPath,
  getManagedScriptFileName,
  getManagedScriptPath,
  getStatusLineScriptFileName,
  getStatusLineScriptPath,
  hasSameManagedHookInvocation,
  type ClaudeCompatibleHookSettings
} from './hook-settings'
import { getManagedStatusLineCommand, getManagedStatusLineScript } from './statusline-script'
import { refreshWindowsClaudeHookFiles } from './windows-hook-files'

const EMPTY_EVENTS: ReadonlySet<string> = new Set()

async function sameFileAsync(left: string, right: string): Promise<boolean> {
  if (resolve(left) === resolve(right)) {
    return true
  }
  try {
    const [leftStats, rightStats] = await Promise.all([
      stat(left, { bigint: true }),
      stat(right, { bigint: true })
    ])
    return leftStats.dev === rightStats.dev && leftStats.ino === rightStats.ino
  } catch (error) {
    return !isDefinitiveAbsence(error)
  }
}

async function isDefaultHomeAliasAsync(
  settings: ClaudeCompatibleHookSettings,
  configDir: string
): Promise<boolean> {
  const configPath = getConfigPath(settings, configDir)
  const defaults = [
    getConfigPath(settings),
    getConfigPath(settings, join(homedir(), settings.configDirName))
  ]
  for (const defaultPath of defaults) {
    if (
      (await sameFileAsync(configDir, dirname(defaultPath))) ||
      (await sameFileAsync(configPath, defaultPath))
    ) {
      return true
    }
  }
  return false
}

function replaceOwnedStatusLineInPlace(
  config: HooksConfig,
  statusLineScriptPath: string,
  isManagedStatusLine: ManagedCommandPredicate
): { config: HooksConfig; changed: boolean } {
  const current = config.statusLine
  const nextCommand = getManagedStatusLineCommand(statusLineScriptPath)
  if (
    !isPlainObject(current) ||
    typeof current.command !== 'string' ||
    !isManagedStatusLine(current.command) ||
    current.command === nextCommand
  ) {
    return { config, changed: false }
  }
  return { config: { ...config, statusLine: { ...current, command: nextCommand } }, changed: true }
}

function refreshOwnedHookInvocation(
  eventName: string,
  existing: HookCommandConfig,
  scriptPath: string,
  settings: ClaudeCompatibleHookSettings,
  exePath: string | null
): HookCommandConfig | null {
  const posix = process.platform !== 'win32'
  const withAsync = (hook: HookCommandConfig): HookCommandConfig =>
    withClaudeAsyncPermissionRequest(
      eventName,
      existing.async === true ? { ...hook, async: true } : hook,
      posix
    )
  const currentForms = getInstalledManagedEventHookForms(eventName, scriptPath, settings, exePath)
  if (currentForms.some((form) => hasSameManagedHookInvocation(existing, withAsync(form)))) {
    return null
  }
  const execForm = Array.isArray(existing.args) && existing.args.length > 0
  const target = withAsync(
    getManagedEventHook(eventName, scriptPath, settings, exePath, { execForm })
  )
  return replaceHookInvocation(existing, target)
}

export async function refreshClaudeManagedScriptsAndEntries(args: {
  agent: AgentHookInstallStatus['agent']
  settings: ClaudeCompatibleHookSettings
  payload: string
  usesWindowsEntry: boolean
  knownEvents: readonly string[]
  options?: ManagedAgentHookScriptRefreshOptions
}): Promise<void> {
  const { agent, settings, payload, usesWindowsEntry, options } = args
  const profiles =
    agent === 'claude' && hasAppEnvironment()
      ? await listClaudeProfileHomesAsync(getAppEnvironment().getPath('userData'))
      : []
  if (agent === 'claude') {
    for (const configDir of [undefined, ...profiles]) {
      await refreshClaudeAgentView(getConfigPath(settings, configDir)).catch((error: unknown) => {
        console.warn('[agent-hooks] Claude agent view refresh failed', error)
      })
    }
  }
  const scriptPath = getManagedScriptPath(settings)
  const refreshed = usesWindowsEntry
    ? await refreshWindowsClaudeHookFiles(scriptPath, payload)
    : { scriptExists: await refreshManagedScriptIfPresent(scriptPath, payload), exePath: null }
  const statusLineScriptPath = getStatusLineScriptPath(settings)
  // Refresh existing statusline scripts without creating new installs.
  const statusLineExists = await refreshManagedScriptIfPresent(
    statusLineScriptPath,
    getManagedStatusLineScript('local')
  )
  const mode = options?.refreshOwnedEntries
  if (!mode) {
    return
  }
  const canRefreshStatusLine = agent === 'claude' && mode === 'all' && statusLineExists
  const targetDirs: (string | undefined)[] = [
    ...(mode === 'all' && (refreshed.scriptExists || canRefreshStatusLine) ? [undefined] : []),
    ...(agent === 'claude' && refreshed.scriptExists ? profiles : [])
  ]
  if (targetDirs.length === 0) {
    return
  }
  const managedDir = dirname(scriptPath)
  const isManagedHook = createManagedCommandMatcher(getManagedScriptFileName(settings), {
    managedDir
  })
  const isManagedStatusLine = canRefreshStatusLine
    ? createManagedCommandMatcher(getStatusLineScriptFileName(settings), {
        managedDir: dirname(statusLineScriptPath)
      })
    : null
  const knownEvents = refreshed.scriptExists ? new Set(args.knownEvents) : EMPTY_EVENTS
  for (const configDir of targetDirs) {
    if (options?.shouldContinue?.() === false) {
      return
    }
    if (configDir !== undefined && (await isDefaultHomeAliasAsync(settings, configDir))) {
      continue
    }
    try {
      await refreshOwnedHookEntriesInFile({
        configPath: getConfigPath(settings, configDir),
        knownEvents,
        isManaged: isManagedHook,
        replaceHook: (eventName, existing) =>
          refreshOwnedHookInvocation(eventName, existing, scriptPath, settings, refreshed.exePath),
        transformConfig:
          configDir === undefined && isManagedStatusLine
            ? (config) =>
                replaceOwnedStatusLineInPlace(config, statusLineScriptPath, isManagedStatusLine)
            : undefined,
        shouldContinue: options?.shouldContinue
      })
    } catch (error) {
      console.warn(`[agent-hooks] Failed to refresh ${agent} hook entries:`, error)
    }
  }
}
