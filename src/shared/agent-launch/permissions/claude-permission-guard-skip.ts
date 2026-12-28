import { CLAUDE_PERMISSION_GUARD_SKIP_ENV } from '../../agent-hook-listener/providers/claude/claude-hook-plugin'
import {
  resolveTuiAgentLaunchEnv,
  type AgentLaunchProfileSettings
} from '../choices/tui-agent-launch-defaults'
import { agentRequiredValueOptions } from '../../agent-session/options/launch/agent-session-option-agent-args'
import { isAgentExecutableToken } from '../startup/agent-executable-args'
import { tokenizeStartupCommand, type AgentStartupShell } from '../startup/tui-agent-startup-shell'
import { agentPermissionHostPlatform, permissionEnvNameMatches } from './agent-permission-env'
import { YOLO_TUI_AGENT_ARGS } from './tui-agent-permissions'

type Environment = Readonly<Record<string, string | undefined>>

/** The values Claude Code reads as on. */
export function skipsClaudePermissionGuard(
  env: Environment | null | undefined,
  platform: NodeJS.Platform | undefined = agentPermissionHostPlatform()
): boolean {
  return Object.entries(env ?? {}).some(
    ([name, value]) =>
      permissionEnvNameMatches(name, CLAUDE_PERMISSION_GUARD_SKIP_ENV, platform) &&
      /^(?:1|true|yes|on)$/i.test(value?.trim() ?? '')
  )
}

/** Whether Orca's own launch settings turn the variable on for any Claude agent. */
export function claudeLaunchSettingsSkipPermissionGuard(
  settings: AgentLaunchProfileSettings | null | undefined,
  platform: NodeJS.Platform | undefined = agentPermissionHostPlatform()
): boolean {
  return (['claude', 'claude-agent-teams'] as const).some((agent) =>
    skipsClaudePermissionGuard(resolveTuiAgentLaunchEnv(agent, settings, platform), platform)
  )
}

/** The mode Claude's own options ask for, the last one winning; the pane's claude function applies the same rule. */
function claudeModeOption(args: readonly string[]): string | undefined {
  const takesValue = agentRequiredValueOptions('claude')
  let mode: string | undefined
  for (let index = 0; index < args.length && args[index] !== '--'; index += 1) {
    const word = args[index]
    if (word === YOLO_TUI_AGENT_ARGS.claude) {
      return 'bypassPermissions'
    }
    if (word.startsWith('--permission-mode=')) {
      mode = word.slice('--permission-mode='.length)
    } else if (takesValue.includes(word)) {
      // Claude takes the next word as the value whatever it looks like, `--` included.
      index += 1
      mode = word === '--permission-mode' ? args[index] : mode
    }
  }
  return mode
}

/** Whether Claude's arguments start it in bypass mode: `config` when its settings decide. */
export function claudeArgsBypass(args: readonly string[]): 'yes' | 'no' | 'config' {
  const mode = claudeModeOption(args)
  return mode === undefined ? 'config' : mode === 'bypassPermissions' ? 'yes' : 'no'
}

/** The same for a whole command: `unknown` when only the shell that runs it can tell its words apart. */
export function claudeCommandBypass(
  command: string,
  shell: AgentStartupShell
): ReturnType<typeof claudeArgsBypass> | 'unknown' {
  const parsed = tokenizeStartupCommand(command, shell)
  if (!parsed.ok) {
    return 'unknown'
  }
  const start = parsed.tokens.findIndex(
    (token) => isAgentExecutableToken(token, ['claude']) || token === 'claude-teams'
  )
  return claudeArgsBypass(parsed.tokens.slice(start + 1))
}
