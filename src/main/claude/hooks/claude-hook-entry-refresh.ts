import { readFile } from 'node:fs/promises'
import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { listClaudeProfileHomesAsync } from '../../claude-accounts/profiles/claude-profile-homes'
import { refreshClaudeAgentView } from '../agent-view/agent-view-install'
import {
  isPlainObject,
  parseHooksJsonText,
  readHooksJson
} from '../../agent-hooks/installation/configuration/hooks-json-read'
import { writeHooksJson } from '../../agent-hooks/installation/configuration/hooks-json-write'
import { writeManagedScript } from '../../agent-hooks/installation/scripts/managed-hook-script-write'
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
  installWindowsClaudeHookExecutable,
  installWindowsClaudeHookFiles,
  refreshWindowsClaudeHookFiles
} from './windows-hook-files'
import {
  getConfigPath,
  getManagedScriptFileName,
  getManagedScriptPath,
  getStatusLineScriptFileName,
  getStatusLineScriptPath,
  getStatusLineSlotState,
  hasSameManagedHookInvocation,
  type ClaudeCompatibleHookSettings
} from './hook-settings'
import {
  claudeManagedHookForms,
  withClaudeAsyncPermissionRequest
} from './claude-async-permission-request'
import { getInstalledManagedEventHookForms, getManagedEventHook } from './claude-managed-event-hook'
import { CLAUDE_MANAGED_EVENTS } from './claude-managed-hook-events'

/** Refreshes existing Claude-family scripts and migrates already-owned settings entries in place. */
export async function refreshClaudeManagedScriptsAndEntries(options: {
  agent: string
  settings: ClaudeCompatibleHookSettings
  payload: string
  usesWindowsEntry: boolean
}): Promise<void> {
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
  for (const configDir of configDirs) {
    await refreshOwnedClaudeSettingsInPlace({
      settings,
      configDir,
      scriptPath,
      payload,
      usesWindowsEntry
    })
  }
}

/** Migrates already-installed owned Claude-family entries in place without adding absent events. */
async function refreshOwnedClaudeSettingsInPlace(options: {
  settings: ClaudeCompatibleHookSettings
  configDir: string | undefined
  scriptPath: string
  payload: string
  usesWindowsEntry: boolean
}): Promise<void> {
  const { settings, configDir, scriptPath, payload, usesWindowsEntry } = options
  const configPath = getConfigPath(settings, configDir)
  const raw = await readFile(configPath, 'utf8').catch(() => null)
  const parsed = raw === null ? null : parseHooksJsonText(raw)
  if (!parsed) {
    return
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
  const statusLineScriptPath = getStatusLineScriptPath(settings)
  const currentStatusLine = getManagedStatusLineCommand(statusLineScriptPath)
  const outdatedStatusLine =
    configDir === undefined &&
    getStatusLineSlotState(parsed, statusLineFileName) === 'managed' &&
    (!isPlainObject(parsed.statusLine) || parsed.statusLine.command !== currentStatusLine)
  if (outdatedEvents.length === 0 && !outdatedStatusLine) {
    return
  }
  const config = readHooksJson(configPath)
  if (!config) {
    return
  }
  const nextHooks = { ...config.hooks }
  const exePath =
    outdatedEvents.length > 0 && usesWindowsEntry
      ? installWindowsClaudeHookExecutable(scriptPath)
      : null
  let wroteEvent = false
  for (const eventName of outdatedEvents) {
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
  const wroteStatusLine =
    outdatedStatusLine && getStatusLineSlotState(config, statusLineFileName) === 'managed'
  if (!wroteEvent && !wroteStatusLine) {
    return
  }
  if (wroteEvent) {
    if (usesWindowsEntry) {
      installWindowsClaudeHookFiles(scriptPath, payload)
    } else {
      writeManagedScript(scriptPath, payload)
    }
  }
  if (wroteStatusLine) {
    writeManagedScript(statusLineScriptPath, getManagedStatusLineScript('local'))
  }
  writeHooksJson(configPath, {
    ...config,
    ...(wroteEvent ? { hooks: nextHooks } : {}),
    ...(wroteStatusLine ? { statusLine: { type: 'command', command: currentStatusLine } } : {})
  })
}
