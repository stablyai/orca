import { CLAUDE_PERMISSION_GUARD_SKIP_ENV } from '../../agent-hook-listener/providers/claude/claude-hook-plugin'
import {
  resolveTuiAgentLaunchEnv,
  type AgentLaunchProfileSettings
} from '../choices/tui-agent-launch-defaults'
import { isAgentExecutableToken } from '../startup/agent-executable-args'
import { tokenizeStartupCommand, type AgentStartupShell } from '../startup/tui-agent-startup-shell'
import { analyzeAgentChoiceWords } from './agent-permission-args'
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

/** Claude's own words: what follows the executable, up to `--`, without the values of other options. */
function claudeOptionWords(tokens: readonly string[]): string[] {
  const words = tokens.slice(
    tokens.findIndex(
      (token) => isAgentExecutableToken(token, ['claude']) || token === 'claude-teams'
    ) + 1
  )
  const { roles } = analyzeAgentChoiceWords('claude', words)
  const isOwn = (index: number): boolean =>
    !roles[index]?.startsWith('value:') || roles[index] === 'value:--permission-mode'
  const end = words.findIndex((word, index) => word === '--' && isOwn(index))
  return words.filter((_word, index) => isOwn(index) && (end === -1 || index < end))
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
  const words = claudeOptionWords(parsed.tokens)
  if (words.includes(YOLO_TUI_AGENT_ARGS.claude ?? '')) {
    return 'yes'
  }
  // Claude takes the last mode it is given.
  const at = words.findLastIndex((word) => /^--permission-mode(?:=|$)/.test(word))
  if (at === -1) {
    return 'config'
  }
  const mode = words[at].split('=')[1] ?? words[at + 1]
  return mode === 'bypassPermissions' ? 'yes' : 'no'
}
