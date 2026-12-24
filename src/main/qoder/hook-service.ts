import { homedir } from 'node:os'
import { resolve } from 'node:path'
import {
  resolveTuiAgentLaunchEnv,
  type AgentLaunchProfileSettings
} from '../../shared/agent-launch/choices/tui-agent-launch-defaults'
import type { ClaudeManagedHookPlan } from '../claude/hooks/claude-managed-hook-events'
import { ClaudeHookService } from '../claude/hook-service'
import { qoderUserConfigDir } from './qoder-config-dir'

// Qoder documents Claude-shaped hooks at https://docs.qoder.com/cli/hooks.
export const QODER_HOOK_EVENTS = [
  'SessionStart',
  'SessionEnd',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PermissionRequest',
  'Stop',
  'StopFailure',
  'Notification',
  'PostCompact'
] as const

// Qoder owns this event contract; Claude version gates and statusline usage do not apply.
export const QODER_MANAGED_HOOK_PLAN: ClaudeManagedHookPlan = {
  install: QODER_HOOK_EVENTS.map((eventName) => ({ eventName, definition: {} })),
  retire: [],
  statusLine: 'leave'
}

export const qoderHookService = new ClaudeHookService({
  agent: 'qoder',
  source: 'qoder',
  displayName: 'Qoder CLI',
  settings: {
    configDirName: '.qoder',
    scriptBaseName: 'qoder-hook',
    usesWindowsCompatLauncher: true,
    windowsHookShell: 'powershell',
    defaultConfigDir: () => qoderUserConfigDir(process.env, homedir(), '.qoder')
  },
  hookPlan: QODER_MANAGED_HOOK_PLAN
})

export const qoderCnHookService = new ClaudeHookService({
  agent: 'qoder-cn',
  source: 'qoder-cn',
  displayName: 'Qoder CLI China',
  settings: {
    configDirName: '.qoder-cn',
    scriptBaseName: 'qoder-cn-hook',
    usesWindowsCompatLauncher: true,
    windowsHookShell: 'powershell',
    defaultConfigDir: () => qoderUserConfigDir(process.env, homedir(), '.qoder-cn')
  },
  hookPlan: QODER_MANAGED_HOOK_PLAN
})

export function qoderCnHookTargetOptions(
  launchSettings?: AgentLaunchProfileSettings
): { configDir: string } | undefined {
  if (!launchSettings) {
    return undefined
  }
  const home = homedir()
  const defaultDir = qoderUserConfigDir(process.env, home, '.qoder-cn')
  const resolvedDir = qoderUserConfigDir(
    { ...process.env, ...resolveTuiAgentLaunchEnv('qoder-cn', launchSettings) },
    home,
    '.qoder-cn'
  )
  if (resolve(resolvedDir) === resolve(defaultDir)) {
    return undefined
  }
  return { configDir: resolvedDir }
}
