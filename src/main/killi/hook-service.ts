import type { ClaudeManagedHookPlan } from '../claude/hooks/claude-managed-hook-events'
import { ClaudeHookService } from '../claude/hook-service'

// killi speaks Claude Code's hook protocol and reads Claude-shaped hooks from ~/.killi/settings.json (killi 0.12+).
export const KILLI_HOOK_EVENTS = [
  'SessionStart',
  'SessionEnd',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'Stop'
] as const

export const KILLI_MANAGED_HOOK_PLAN: ClaudeManagedHookPlan = {
  install: KILLI_HOOK_EVENTS.map((eventName) => ({ eventName, definition: {} })),
  retire: [],
  statusLine: 'leave'
}

export const killiHookService = new ClaudeHookService({
  agent: 'killi',
  source: 'killi',
  displayName: 'killi',
  settings: {
    configDirName: '.killi',
    scriptBaseName: 'killi-hook',
    // killi ships for macOS and Linux only.
    usesWindowsCompatLauncher: false
  },
  hookPlan: KILLI_MANAGED_HOOK_PLAN
})
