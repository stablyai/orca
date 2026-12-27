import { homedir } from 'node:os'
import { join } from 'node:path'
import { resolveHomeDirOverride } from '../../shared/file-access/home-path-expansion'
import type { ClaudeManagedHookPlan } from '../claude/hooks/claude-managed-hook-events'
import { ClaudeHookService } from '../claude/hook-service'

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
    usesWindowsCompatLauncher: true,
    // CodeBuddy keeps settings.json, hooks included, in CODEBUDDY_CONFIG_DIR when it is set.
    defaultConfigDir: () =>
      resolveHomeDirOverride(process.env.CODEBUDDY_CONFIG_DIR, homedir()) ??
      join(homedir(), '.codebuddy')
  },
  hookPlan: CODEBUDDY_MANAGED_HOOK_PLAN
})
