/** Why a host cannot open a structured chat for an agent there; `windows`: none exists on a Windows host. */
export type StructuredAgentCreateSupportReason =
  | 'agent'
  | 'remote'
  | 'wsl'
  | 'windows'
  | 'chat-program'
  | 'workspace-access'

/** The `agentSession.createSupport` reply, read by the desktop and the phone alike. */
export type StructuredAgentCreateSupportReply = {
  supported: boolean
  /** Session History can open the original thread on this workspace's Codex server. */
  externalCodex?: true
  reason?: StructuredAgentCreateSupportReason
}
