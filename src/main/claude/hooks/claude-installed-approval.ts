import { readFile } from 'node:fs/promises'
import type { AgentLaunchProfileSettings } from '#shared/agent-launch/choices/tui-agent-launch-defaults'
import { isPlainRecord } from '#shared/validation/plain-record'
import { parseHooksJsonText } from '../../agent-hooks/installation/configuration/hooks-json-read'
import { writeHooksJsonAsync } from '../../agent-hooks/installation/configuration/hooks-json-write-async'
import {
  isClaudeApprovalHookRetired,
  setClaudeApprovalHookRetired
} from '../../agent-hooks/server/program-status/claude-approval-hook-state'
import { publishClaudeHookPlugin } from './claude-hook-plugin'
import { getInstalledManagedEventHookForms } from './claude-managed-event-hook'
import { CLAUDE_EVENTS, type ClaudeManagedHookPlan } from './claude-managed-hook-events'
import { hostSkipsClaudePermissionGuard } from './claude-permission-hook-placement'
import {
  applyManagedHooks,
  CLAUDE_HOOK_SETTINGS,
  findManagedEventHookForms,
  getConfigPath,
  getManagedScriptFileName,
  getManagedScriptPath
} from './hook-settings'
import { getWindowsClaudeHookExecutablePath } from './windows-hook-files'

async function readInstallation(configPath: string) {
  const raw = await readFile(configPath, 'utf8').catch(() => null)
  const config = raw ? parseHooksJsonText(raw) : null
  if (!config || !isPlainRecord(config.hooks)) {
    return
  }
  if ('PermissionRequest' in config.hooks && !Array.isArray(config.hooks.PermissionRequest)) {
    return
  }
  const scriptPath = getManagedScriptPath()
  const exePath =
    process.platform === 'win32' ? getWindowsClaudeHookExecutablePath(scriptPath) : null
  const forms = (event: string) =>
    getInstalledManagedEventHookForms(event, scriptPath, CLAUDE_HOOK_SETTINGS, exePath)
  const match = (event: string) => findManagedEventHookForms(config, [event], forms).matchedForms[0]
  // PostToolBatch predates Claude's skip variable and uses the same launcher as PermissionRequest.
  const launcher = match('PostToolBatch')
  if (launcher === undefined) {
    return
  }
  return {
    raw,
    config,
    scriptPath,
    exePath,
    forms,
    launcher,
    retired: match('PermissionRequest') === undefined
  }
}

// Reattached sessions need the same terminal-report fallback without reinstalling anything.
export async function restoreClaudeApprovalState(): Promise<void> {
  const installed = await readInstallation(getConfigPath())
  if (installed) {
    setClaudeApprovalHookRetired(installed.retired)
  }
}

const approval = CLAUDE_EVENTS.filter((event) => event.eventName === 'PermissionRequest')

export async function updateInstalledClaudeApproval(
  configPath: string,
  settings: AgentLaunchProfileSettings,
  current: () => boolean
): Promise<void> {
  const retire = await hostSkipsClaudePermissionGuard(settings)
  if (retire === isClaudeApprovalHookRetired() || configPath !== getConfigPath() || !current()) {
    return
  }
  const installed = await readInstallation(configPath)
  if (!installed || installed.retired === retire || !current()) {
    return
  }
  const { raw, config, forms, launcher, scriptPath, exePath } = installed
  const plan: ClaudeManagedHookPlan = {
    install: retire ? [] : approval,
    retire: retire ? approval : [],
    statusLine: 'leave'
  }
  const next = applyManagedHooks(
    config,
    (event) => forms(event)[launcher],
    getManagedScriptFileName(),
    plan,
    process.platform !== 'win32'
  )
  if (await writeHooksJsonAsync(configPath, next, { expectedRaw: raw, shouldContinue: current })) {
    setClaudeApprovalHookRetired(retire)
    publishClaudeHookPlugin(
      { agent: 'claude', settings: CLAUDE_HOOK_SETTINGS },
      next.hooks ?? {},
      plan,
      scriptPath,
      exePath
    )
  }
}
