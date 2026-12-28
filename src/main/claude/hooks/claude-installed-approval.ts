import { lstat, readFile, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { AgentLaunchProfileSettings } from '#shared/agent-launch/choices/tui-agent-launch-defaults'
import { isPlainRecord } from '#shared/validation/plain-record'
import { parseHooksJsonText } from '../../agent-hooks/installation/configuration/hooks-json-read'
import { writeHooksJsonAsync } from '../../agent-hooks/installation/configuration/hooks-json-write-async'
import {
  isClaudeApprovalHookRetired,
  setClaudeApprovalHookRetired
} from '../../agent-hooks/server/program-status/claude-approval-hook-state'
import { refreshClaudeHookPlugin } from './claude-hook-plugin'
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
  if (!(await stat(configPath).catch(() => null))?.isFile()) {
    return
  }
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
): Promise<boolean | undefined> {
  const retire = await hostSkipsClaudePermissionGuard(settings)
  if (retire === isClaudeApprovalHookRetired() || configPath !== getConfigPath() || !current()) {
    return
  }
  if (!(await editApproval(configPath, retire, current))) {
    return
  }
  setClaudeApprovalHookRetired(retire)
  refreshClaudeHookPlugin((path) => editInstalledCopy(path, retire, current))
  return retire
}

export async function updateClaudeProfileApproval(
  home: string,
  retire: boolean,
  current: () => boolean
): Promise<void> {
  await editInstalledCopy(getConfigPath(undefined, home), retire, current)
}

// Both copies live three directories below userData. Never follow a replacement link.
async function editInstalledCopy(configPath: string, retire: boolean, current: () => boolean) {
  const dir = dirname(configPath)
  const paths = [configPath, dir, dirname(dir), dirname(dirname(dir))]
  const [file, ...parents] = await Promise.all(paths.map((path) => lstat(path).catch(() => null)))
  if (file?.isFile() && parents.every((entry) => entry?.isDirectory()) && current()) {
    await editApproval(configPath, retire, current)
  }
}

async function editApproval(
  configPath: string,
  retire: boolean,
  current: () => boolean
): Promise<boolean> {
  const installed = await readInstallation(configPath)
  if (!installed || installed.retired === retire || !current()) {
    return false
  }
  const { raw, config, forms, launcher } = installed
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
  return writeHooksJsonAsync(configPath, next, { expectedRaw: raw, shouldContinue: current })
}
