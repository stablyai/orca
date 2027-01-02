import { quoteStartupArg, type AgentStartupShell } from './tui-agent-startup-shell'

export type ClaudeCloudRequest =
  | { kind: 'start'; goal: string }
  /** Without an id, Claude lists this repository's cloud sessions to pick from. */
  | { kind: 'resume'; sessionId?: string }

/** Marks a tab's startup line as one Orca quoted, as `launchAgent` does for an agent launch. A cloud
 *  start records no agent launch, because a replay would start a second cloud session. */
const CLAUDE_CLOUD_LAUNCH_ENV = 'ORCA_CLAUDE_CLOUD_LAUNCH'
export const CLAUDE_CLOUD_START_FLAG = '--cloud='

export function withClaudeCloudLaunchMark(env?: Record<string, string>): Record<string, string> {
  return { ...env, [CLAUDE_CLOUD_LAUNCH_ENV]: '1' }
}

export function isClaudeCloudLaunch(env: Record<string, string> | undefined): boolean {
  return env?.[CLAUDE_CLOUD_LAUNCH_ENV] === '1'
}

const SESSION_REFERENCE = /^(?:https:\/\/claude\.ai\/code\/)?(session_[A-Za-z0-9]+)(?:[/?#]\S*)?$/

/** Claude reads `--cloud=<session id or link>` as "attach", which most accounts refuse, so resume it here instead. */
export function claudeCloudRequestFromGoal(goal: string): ClaudeCloudRequest {
  const text = goal.trim()
  const sessionId = SESSION_REFERENCE.exec(text)?.[1]
  return sessionId ? { kind: 'resume', sessionId } : { kind: 'start', goal: text }
}

/** cmd.exe has no quoted newline; any other control byte would edit the line as it is typed. */
function typeableGoal(goal: string, shell: AgentStartupShell): string {
  const text = goal.replace(/\r\n?/g, '\n')
  // eslint-disable-next-line no-control-regex -- control bytes are what this removes
  return text.replace(shell === 'cmd' ? /[\x00-\x1f\x7f]+/g : /[\x00-\x09\x0b-\x1f\x7f]+/g, ' ')
}

/** Appends the cloud flag to a built Claude command. Claude refuses the goal after `--`, so it is bound with `=`. */
export function withClaudeCloudArg(
  command: string,
  request: ClaudeCloudRequest,
  shell: AgentStartupShell
): string {
  if (request.kind === 'start') {
    return `${command} ${quoteStartupArg(`${CLAUDE_CLOUD_START_FLAG}${typeableGoal(request.goal, shell)}`, shell)}`
  }
  return request.sessionId
    ? `${command} --teleport ${quoteStartupArg(request.sessionId, shell)}`
    : `${command} --teleport`
}
