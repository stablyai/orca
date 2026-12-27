import { isTeamBlockedOptInOwnRecord, isAgentFullAccessBlocked } from './agent-full-access-policy'
import type { AgentSessionRecord } from '../../agent-session/lifecycle/agent-session-record'
import {
  chatAsksNoApprovals,
  savableChatPermissionModes,
  savedChatPermissionMode
} from './agent-chat-permission-support'
import {
  accessRank,
  isAgentChatPermissionChoice,
  isAgentChatPermissionMode
} from './agent-chat-permission-values'

export type ConfiguredChatPermission = { mode: string | null; agentOverride: boolean }

// Own can be unrestricted, so only Full access can inherit a target's Own override.
const PERMISSION_BREADTH = ['ask', 'accept-edits', 'auto', 'full-access', 'own']

/** Target overrides cap a switch; an all-agents default never replaces a chat's own choice. */
export function switchedChatPermissionMode(
  agent: string,
  pickedMode: string | undefined,
  current: Pick<AgentSessionRecord, 'provider' | 'permissionMode' | 'permissionModeOrigin'>,
  configured?: ConfiguredChatPermission | null
): string | undefined {
  const support = savableChatPermissionModes(agent)
  if (!support) {
    return undefined
  }
  if (
    isTeamBlockedOptInOwnRecord(current) ||
    (current.permissionMode === 'full-access' &&
      current.permissionModeOrigin === 'cross-agent-worker-opt-in' &&
      isAgentFullAccessBlocked())
  ) {
    return 'ask'
  }
  let bound = chatAsksNoApprovals(current.provider)
    ? (configured?.mode ?? undefined)
    : current.permissionMode
  if (agent !== current.provider && configured?.agentOverride) {
    const cap = configured.mode
    if (bound === 'own' || (bound === 'full-access' && cap === 'own')) {
      bound = cap ?? bound
    } else if (
      isAgentChatPermissionMode(cap) &&
      isAgentChatPermissionMode(bound) &&
      accessRank(cap) <= accessRank(savedChatPermissionMode(support, bound))
    ) {
      bound = cap
    }
  }
  const compatible = isAgentChatPermissionChoice(bound)
    ? savedChatPermissionMode(support, bound)
    : undefined
  const acceptsPick =
    isAgentChatPermissionChoice(pickedMode) &&
    (pickedMode === 'own' || support.modes.some((mode) => mode === pickedMode)) &&
    !(
      agent !== current.provider &&
      configured?.agentOverride &&
      configured.mode === 'own' &&
      pickedMode === 'full-access'
    )
  return acceptsPick &&
    PERMISSION_BREADTH.indexOf(pickedMode) <= Math.max(PERMISSION_BREADTH.indexOf(bound ?? ''), 0)
    ? pickedMode
    : compatible
}
