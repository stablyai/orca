/** Lightweight local structured-chat agent IDs shared by the runtime registries and offline hook policy. */

export const BUILTIN_STRUCTURED_CHAT_AGENT_IDS = ['pi', 'codex', 'claude'] as const
export type BuiltinStructuredChatAgentId = (typeof BUILTIN_STRUCTURED_CHAT_AGENT_IDS)[number]

export const ACP_STRUCTURED_CHAT_AGENT_IDS = [
  'grok',
  'opencode',
  'opencode2',
  'omp',
  'antigravity',
  'copilot',
  'kimi',
  'cursor',
  'hermes',
  'kiro',
  'goose',
  'aug',
  'kilo',
  'mimo-code',
  'gemini',
  'droid',
  'qwen-code',
  'cline',
  'devin',
  'codebuddy',
  'dsh',
  'qoder-cn'
] as const
export type AcpStructuredChatAgentId = (typeof ACP_STRUCTURED_CHAT_AGENT_IDS)[number]

export const LOCAL_STRUCTURED_CHAT_AGENT_IDS = [
  ...BUILTIN_STRUCTURED_CHAT_AGENT_IDS,
  ...ACP_STRUCTURED_CHAT_AGENT_IDS
] as const
export type LocalStructuredChatAgentId = (typeof LOCAL_STRUCTURED_CHAT_AGENT_IDS)[number]

const LOCAL_STRUCTURED_CHAT_AGENT_ID_SET: ReadonlySet<string> = new Set(
  LOCAL_STRUCTURED_CHAT_AGENT_IDS
)

export function isLocalStructuredChatAgent(agent: string): agent is LocalStructuredChatAgentId {
  return LOCAL_STRUCTURED_CHAT_AGENT_ID_SET.has(agent)
}
