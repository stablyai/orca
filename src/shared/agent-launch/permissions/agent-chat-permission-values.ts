/** A chat's own permission choice. Saved in chat records and settings: never rename a value. */
export type AgentChatPermissionChoice = 'own' | AgentChatPermissionMode

export type AgentChatPermissionMode = 'dont-ask' | 'ask' | 'accept-edits' | 'auto' | 'full-access'

export function isAgentChatPermissionChoice(value: unknown): value is AgentChatPermissionChoice {
  return value === 'own' || isAgentChatPermissionMode(value)
}

/** Picker order: least to most access. */
export const AGENT_CHAT_PERMISSION_MODES = [
  'dont-ask',
  'ask',
  'accept-edits',
  'auto',
  'full-access'
] as const satisfies readonly AgentChatPermissionMode[]

/** The modes shipped clients understand: newer modes publish to them as Ask. */
export const LEGACY_AGENT_CHAT_PERMISSION_MODES = [
  'ask',
  'accept-edits',
  'auto',
  'full-access'
] as const satisfies readonly AgentChatPermissionMode[]

export function accessRank(mode: AgentChatPermissionMode): number {
  return AGENT_CHAT_PERMISSION_MODES.indexOf(mode)
}

export function isAgentChatPermissionMode(value: unknown): value is AgentChatPermissionMode {
  return AGENT_CHAT_PERMISSION_MODES.some((mode) => mode === value)
}

export function isLegacyAgentChatPermissionMode(value: unknown): value is AgentChatPermissionMode {
  return LEGACY_AGENT_CHAT_PERMISSION_MODES.some((mode) => mode === value)
}
