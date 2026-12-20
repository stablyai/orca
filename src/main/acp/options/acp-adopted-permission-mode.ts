import type { AgentChatPermissionMode } from '../../../shared/agent-launch/permissions/agent-chat-permission-mode'

// Enforced mode an adopted CLI session keeps at handshake, until one of its mode writes is confirmed.
const adoptedEnforcedModes = new WeakMap<object, AgentChatPermissionMode>()

export function setAcpAdoptedEnforcedMode(session: object, mode: AgentChatPermissionMode): void {
  adoptedEnforcedModes.set(session, mode)
}

/** The enforced mode of an adopted CLI session, until a confirmed write supersedes it. */
export function acpAdoptedEnforcedMode(session: object): AgentChatPermissionMode | undefined {
  return adoptedEnforcedModes.get(session)
}

export function clearAcpAdoptedEnforcedMode(session: object): void {
  adoptedEnforcedModes.delete(session)
}
