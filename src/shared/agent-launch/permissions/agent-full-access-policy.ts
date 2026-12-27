import type { AgentSessionRecord } from '../../agent-session/lifecycle/agent-session-record'
import type { AgentPermissionChoice } from './tui-agent-permission-choice'

let readBlocked: () => boolean = () => false

/** Each process answers from its own copy of the team's rules; unset, nothing is blocked. */
export function setAgentFullAccessPolicy(blocked: () => boolean): void {
  readBlocked = blocked
}

/** The team doesn't let agents run without asking. Orca then never starts or keeps one that way. */
export function isAgentFullAccessBlocked(): boolean {
  return readBlocked()
}

/** What a stored choice runs as: Full access asks while the team blocks it, and returns after. */
export function allowedAgentPermission<T extends AgentPermissionChoice | undefined>(
  choice: T
): T | 'ask' {
  return choice === 'full-access' && isAgentFullAccessBlocked() ? 'ask' : choice
}

export function isTeamBlockedOptInOwnRecord(
  record: Pick<AgentSessionRecord, 'permissionMode' | 'permissionModeOrigin'>
): boolean {
  return (
    record.permissionMode === 'own' &&
    record.permissionModeOrigin === 'cross-agent-worker-opt-in' &&
    isAgentFullAccessBlocked()
  )
}
