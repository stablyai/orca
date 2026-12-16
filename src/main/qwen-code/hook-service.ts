import { homedir } from 'node:os'
import { ClaudeHookService } from '../claude/hook-service'
import type { ClaudeManagedHookPlan } from '../claude/hooks/claude-managed-hook-events'
import type { ClaudeCompatibleHookSettings } from '../claude/hooks/hook-settings'
import { qwenHomeConfigDir } from './qwen-config-dir'

// Qwen's hook enum is authoritative; Claude's version table and statusline do not apply.
export const QWEN_CODE_HOOK_EVENTS = [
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
  'SubagentStart',
  'SubagentStop'
] as const

export const QWEN_CODE_MANAGED_HOOK_PLAN: ClaudeManagedHookPlan = {
  install: QWEN_CODE_HOOK_EVENTS.map((eventName) => ({ eventName, definition: {} })),
  retire: [],
  statusLine: 'leave'
}

export const QWEN_CODE_HOOK_SETTINGS: ClaudeCompatibleHookSettings = {
  configDirName: '.qwen',
  scriptBaseName: 'qwen-code-hook',
  usesWindowsCompatLauncher: true,
  windowsHookShell: 'powershell',
  defaultConfigDir: () => qwenHomeConfigDir(process.env, homedir())
}

export const qwenCodeHookService = new ClaudeHookService({
  agent: 'qwen-code',
  source: 'qwen-code',
  displayName: 'Qwen Code',
  settings: QWEN_CODE_HOOK_SETTINGS,
  hookPlan: QWEN_CODE_MANAGED_HOOK_PLAN
})
