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
function claudeModeOption(tokens: readonly string[]): string | undefined {
  const takesValue = agentRequiredValueOptions('claude')
  const start = tokens.findIndex(
    (token) => isAgentExecutableToken(token, ['claude']) || token === 'claude-teams'
  )
  let mode: string | undefined
  for (let index = start + 1; index < tokens.length && tokens[index] !== '--'; index += 1) {
    const word = tokens[index]
    if (word === YOLO_TUI_AGENT_ARGS.claude) {
      return 'bypassPermissions'
    }
    if (word.startsWith('--permission-mode=')) {
      mode = word.slice('--permission-mode='.length)
    } else if (takesValue.includes(word)) {
      // Claude takes the next word as the value whatever it looks like, `--` included.
      index += 1
      mode = word === '--permission-mode' ? tokens[index] : mode
    }
  }
  return mode
}

/** Whether a Claude command starts in bypass mode: `config` when Claude's settings decide, `unknown` when
 *  only the shell that runs the command can tell its words apart. */
export function claudeCommandBypass(
  command: string,
  shell: AgentStartupShell
): 'yes' | 'no' | 'config' | 'unknown' {
  const parsed = tokenizeStartupCommand(command, shell)
  if (!parsed.ok) {
    return 'unknown'
  }
  const mode = claudeModeOption(parsed.tokens)
  return mode === undefined ? 'config' : mode === 'bypassPermissions' ? 'yes' : 'no'
}
