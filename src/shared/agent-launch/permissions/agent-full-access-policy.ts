import type { AgentPermissionChoice } from './tui-agent-permission-choice'

let readBlocked: () => boolean = () => false

/** Each process answers from its own copy of the team's rules; unset, nothing is blocked. */
export function setAgentFullAccessPolicy(blocked: () => boolean): void {
  readBlocked = blocked
}

/** The team doesn't let agents run without asking. Orca then never starts or keeps one that way.
 *  An agent with no mode that asks (`chatAsksNoApprovals`) is outside the rule. */
export function isAgentFullAccessBlocked(): boolean {
  return readBlocked()
}

/** What a stored choice runs as: Full access asks while the team blocks it, and returns after. */
export function allowedAgentPermission<T extends AgentPermissionChoice | undefined>(
  choice: T
): T | 'ask' {
  return choice === 'full-access' && isAgentFullAccessBlocked() ? 'ask' : choice
}
