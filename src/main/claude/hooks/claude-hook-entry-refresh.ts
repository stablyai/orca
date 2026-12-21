import { readFile } from 'node:fs/promises'
import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { listClaudeProfileHomesAsync } from '../../claude-accounts/profiles/claude-profile-homes'
import { refreshClaudeAgentView } from '../agent-view/agent-view-install'
import {
  isPlainObject,
  parseHooksJsonText
} from '../../agent-hooks/installation/configuration/hooks-json-read'
import type { HooksConfig } from '../../agent-hooks/installation/configuration/hook-config-schema'
import { refreshManagedScriptIfPresent } from '../../agent-hooks/installation/scripts/managed-hook-script-refresh'
import {
  createManagedCommandMatcher,
  hookDefinitionHasManagedCommand,
  removeManagedCommands,
  withPreviousManagedAsync
} from '../../agent-hooks/installation/commands/managed-hook-command-matching'
import { getManagedStatusLineCommand, getManagedStatusLineScript } from './statusline-script'
import {
  getWindowsClaudeHookExecutablePath,
  refreshWindowsClaudeHookFiles
} from './windows-hook-files'
import {
  applyManagedHooks,
  getConfigPath,
  getManagedScriptFileName,
  getManagedScriptPath,
  getStatusLineScriptFileName,
  getStatusLineScriptPath,
  getStatusLineSlotState,
  hasSameManagedHookInvocation,
  type ClaudeCompatibleHookSettings
} from './hook-settings'
import { claudeAcceptsExecFormHooks } from '../cli-capabilities/claude-hook-event-versions'
import {
  claudeManagedHookForms,
  withClaudeAsyncPermissionRequest
} from './claude-async-permission-request'
import { getInstalledManagedEventHookForms, getManagedEventHook } from './claude-managed-event-hook'
import { CLAUDE_MANAGED_EVENTS, type ClaudeManagedHookPlan } from './claude-managed-hook-events'

export type ClaudeOwnedRefreshScan = {
  outdatedEvents: string[]
  outdatedStatusLine: boolean
  outdated: boolean
}

/** Async refresh of existing scripts plus scan for owned settings entries that need migration. */
export async function refreshClaudeScriptsAndScanOwned(options: {
  agent: string
  settings: ClaudeCompatibleHookSettings
  payload: string
  usesWindowsEntry: boolean
}): Promise<{ configDir: string | undefined; scan: ClaudeOwnedRefreshScan }[]> {
  const { agent, settings, payload, usesWindowsEntry } = options
  const profiles =
    agent === 'claude' && hasAppEnvironment()
      ? await listClaudeProfileHomesAsync(getAppEnvironment().getPath('userData'))
      : []
  const configDirs = agent === 'claude' ? [undefined, ...profiles] : [undefined]
  if (agent === 'claude') {
    for (const configDir of configDirs) {
      await refreshClaudeAgentView(getConfigPath(settings, configDir)).catch((error: unknown) => {
        console.warn('[agent-hooks] Claude agent view refresh failed', error)
      })
    }
  }
  const scriptPath = getManagedScriptPath(settings)
  await (usesWindowsEntry
    ? refreshWindowsClaudeHookFiles(scriptPath, payload)
    : refreshManagedScriptIfPresent(scriptPath, payload))
  // Refresh existing statusline scripts without creating new installs.
  await refreshManagedScriptIfPresent(
    getStatusLineScriptPath(settings),
    getManagedStatusLineScript('local')
  )
  const outdated: { configDir: string | undefined; scan: ClaudeOwnedRefreshScan }[] = []
  for (const configDir of configDirs) {
    const scan = await scanOwnedClaudeEntries({ settings, configDir, scriptPath, usesWindowsEntry })
    if (scan.outdated) {
      outdated.push({ configDir, scan })
    }
  }
  return outdated
}

async function scanOwnedClaudeEntries(options: {
  settings: ClaudeCompatibleHookSettings
  configDir: string | undefined
  scriptPath: string
  usesWindowsEntry: boolean
}): Promise<ClaudeOwnedRefreshScan> {
  const { settings, configDir, scriptPath, usesWindowsEntry } = options
  const raw = await readFile(getConfigPath(settings, configDir), 'utf8').catch(() => null)
  const parsed = raw === null ? null : parseHooksJsonText(raw)
  if (!parsed) {
    return { outdatedEvents: [], outdatedStatusLine: false, outdated: false }
  }
  const isManaged = createManagedCommandMatcher(getManagedScriptFileName(settings))
  const scanExePath = usesWindowsEntry ? getWindowsClaudeHookExecutablePath(scriptPath) : null
  const outdatedEvents: string[] = []
  for (const [eventName, definitions] of Object.entries(parsed.hooks ?? {})) {
    const managed = Array.isArray(definitions)
      ? definitions.filter((definition) => hookDefinitionHasManagedCommand(definition, isManaged))
      : []
    if (managed.length === 0) {
      continue
    }
    const managedHooks = managed.flatMap((d) =>
      (d.hooks ?? []).filter((hook) =>
        hookDefinitionHasManagedCommand({ hooks: [hook] }, isManaged)
      )
    )
    const currentForms = claudeManagedHookForms(
      eventName,
      getInstalledManagedEventHookForms(eventName, scriptPath, settings, scanExePath)
    )
    if (
      managed.length !== 1 ||
      managedHooks.length !== 1 ||
      !currentForms.some((expected) => hasSameManagedHookInvocation(managedHooks[0], expected))
    ) {
      outdatedEvents.push(eventName)
    }
  }
  const statusLineFileName = getStatusLineScriptFileName(settings)
  const currentStatusLine = getManagedStatusLineCommand(getStatusLineScriptPath(settings))
  const outdatedStatusLine =
    configDir === undefined &&
    getStatusLineSlotState(parsed, statusLineFileName) === 'managed' &&
    (!isPlainObject(parsed.statusLine) || parsed.statusLine.command !== currentStatusLine)
  return {
    outdatedEvents,
    outdatedStatusLine,
    outdated: outdatedEvents.length > 0 || outdatedStatusLine
  }
}

/** Pure config mutation for full installs and in-place owned-only refreshes. */
export function buildClaudeInstallConfig(
  config: HooksConfig,
  options: {
    configDir: string | undefined
    claudeVersion?: string
    scriptPath: string
    settings: ClaudeCompatibleHookSettings
    exePath: string | null
    plan: ClaudeManagedHookPlan | null
    refreshOwned?: ClaudeOwnedRefreshScan
  }
): {
  nextConfig: HooksConfig
  wroteEvent: boolean
  statusLineAction: ClaudeManagedHookPlan['statusLine']
} {
  const { configDir, claudeVersion, scriptPath, settings, exePath, plan, refreshOwned } = options
  if (!refreshOwned) {
    const execForm = claudeAcceptsExecFormHooks(claudeVersion)
    const nextConfig = applyManagedHooks(
      config,
      (eventName) => getManagedEventHook(eventName, scriptPath, settings, exePath, { execForm }),
      getManagedScriptFileName(settings),
      plan!,
      process.platform !== 'win32'
    )
    return {
      nextConfig,
      wroteEvent: true,
      statusLineAction: configDir === undefined ? plan!.statusLine : 'leave'
    }
  }
  const isManaged = createManagedCommandMatcher(getManagedScriptFileName(settings))
  const nextHooks = { ...config.hooks }
  let wroteEvent = false
  for (const eventName of refreshOwned.outdatedEvents) {
    const current = Array.isArray(nextHooks[eventName]) ? nextHooks[eventName] : []
    if (!current.some((definition) => hookDefinitionHasManagedCommand(definition, isManaged))) {
      continue
    }
    const existingExecForm = current.some((d) =>
      (d.hooks ?? []).some(
        (hook) =>
          Array.isArray(hook.args) &&
          hook.args.length > 0 &&
          hookDefinitionHasManagedCommand({ hooks: [hook] }, isManaged)
      )
    )
    const planned = getManagedEventHook(eventName, scriptPath, settings, exePath, {
      execForm: existingExecForm
    })
    const hook = withClaudeAsyncPermissionRequest(
      eventName,
      withPreviousManagedAsync(planned, current, isManaged),
      process.platform !== 'win32'
    )
    const eventDef =
      CLAUDE_MANAGED_EVENTS.find((event) => event.eventName === eventName)?.definition ?? {}
    nextHooks[eventName] = [
      ...removeManagedCommands(current, isManaged),
      { ...eventDef, hooks: [hook] }
    ]
    wroteEvent = true
  }
  const statusLineAction: ClaudeManagedHookPlan['statusLine'] =
    configDir === undefined &&
    refreshOwned.outdatedStatusLine &&
    getStatusLineSlotState(config, getStatusLineScriptFileName(settings)) === 'managed'
      ? 'install'
      : 'leave'
  return {
    nextConfig: wroteEvent ? { ...config, hooks: nextHooks } : config,
    wroteEvent,
    statusLineAction
  }
}
