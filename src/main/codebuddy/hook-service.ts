import { homedir } from 'node:os'
import { join } from 'node:path'
import type { ClaudeManagedHookPlan } from '../claude/hooks/claude-managed-hook-events'
import type { ClaudeCompatibleHookSettings } from '../claude/hooks/hook-settings'
import { ClaudeHookService } from '../claude/hook-service'
import { resolveHomeDirOverride } from '../filesystem/home-path-expansion'

export const CODEBUDDY_HOOK_EVENTS = [
  'SessionStart',
  'SessionEnd',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PermissionRequest',
  'Stop',
  'StopFailure',
  'Notification'
] as const

export const CODEBUDDY_MANAGED_HOOK_PLAN: ClaudeManagedHookPlan = {
  install: CODEBUDDY_HOOK_EVENTS.map((eventName) => ({ eventName, definition: {} })),
  retire: [],
  statusLine: 'leave'
}

export const codebuddyHookService = new ClaudeHookService({
  agent: 'codebuddy',
  source: 'codebuddy',
  displayName: 'CodeBuddy',
  settings: {
    configDirName: '.codebuddy',
    scriptBaseName: 'codebuddy-hook',
    // No `shell: 'powershell'`: CodeBuddy runs that as bare `pwsh`, absent on stock Windows (#27182).
    usesWindowsCompatLauncher: true
  },
  hookPlan: CODEBUDDY_MANAGED_HOOK_PLAN
})

export const CODEBUDDY_CN_HOOK_SETTINGS: ClaudeCompatibleHookSettings = {
  configDirName: '.codebuddy-cn',
  scriptBaseName: 'codebuddy-cn-hook',
  usesWindowsCompatLauncher: true,
  defaultConfigDir: () => {
    const home = homedir()
    return (
      resolveHomeDirOverride(process.env.CODEBUDDY_CN_CONFIG_DIR, home) ??
      join(home, '.codebuddy-cn')
    )
  }
}

export const codebuddyCnHookService = new ClaudeHookService({
  agent: 'codebuddy-cn',
  source: 'codebuddy-cn',
  displayName: 'CodeBuddy CN',
  settings: CODEBUDDY_CN_HOOK_SETTINGS,
  hookPlan: CODEBUDDY_MANAGED_HOOK_PLAN
})
