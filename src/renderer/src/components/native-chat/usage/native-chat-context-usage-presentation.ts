import type { Translate } from '@/i18n/use-translate'
import type { AgentSessionContextUsageChild } from '../../../../../shared/agent-session/conversation-context/agent-session-context-usage'
import type {
  ContextUsageRow,
  ContextUsageSlot,
  NativeChatContextUsageSummary
} from '../../../../../shared/native-chat/native-chat-context-usage-summary'

/** What the ring shows: a reading, or `pending` once a compaction or model change voids the last one. */
export type NativeChatContextUsageReading = NativeChatContextUsageSummary | 'pending'

/** Keyed by the provider's stable row id; unknown or missing ids show the provider's name. */
const CATEGORY_LABELS = new Map<string, (t: Translate) => string>([
  ['used', (t) => t('components.native-chat.contextUsage.used', 'Used')],
  [
    'system_prompt',
    (t) => t('components.native-chat.contextUsage.categories.systemPrompt', 'System prompt')
  ],
  [
    'system_tools',
    (t) => t('components.native-chat.contextUsage.categories.systemTools', 'System tools')
  ],
  [
    'system_tools_deferred',
    (t) =>
      t(
        'components.native-chat.contextUsage.categories.deferredSystemTools',
        'System tools (deferred)'
      )
  ],
  ['mcp_tools', (t) => t('components.native-chat.contextUsage.categories.mcpTools', 'MCP tools')],
  [
    'mcp_tools_deferred',
    (t) =>
      t('components.native-chat.contextUsage.categories.deferredMcpTools', 'MCP tools (deferred)')
  ],
  [
    'mcp_instructions',
    (t) => t('components.native-chat.contextUsage.categories.mcpInstructions', 'MCP instructions')
  ],
  [
    'custom_agents',
    (t) => t('components.native-chat.contextUsage.categories.customAgents', 'Custom agents')
  ],
  ['subagents', (t) => t('components.native-chat.contextUsage.categories.subagents', 'Subagents')],
  ['user_rules', (t) => t('components.native-chat.contextUsage.categories.userRules', 'Rules')],
  [
    'memory_files',
    (t) => t('components.native-chat.contextUsage.categories.memoryFiles', 'Memory files')
  ],
  ['skills', (t) => t('components.native-chat.contextUsage.categories.skills', 'Skills')],
  ['plugins', (t) => t('components.native-chat.contextUsage.categories.plugins', 'Plugins')],
  ['messages', (t) => t('components.native-chat.contextUsage.categories.messages', 'Messages')],
  ['other', (t) => t('components.native-chat.contextUsage.categories.other', 'Other')],
  [
    'autocompact_buffer',
    (t) =>
      t('components.native-chat.contextUsage.categories.autocompactBuffer', 'Autocompact buffer')
  ],
  [
    'compact_buffer',
    (t) => t('components.native-chat.contextUsage.categories.compactBuffer', 'Compact buffer')
  ],
  ['free_space', (t) => t('components.native-chat.contextUsage.categories.freeSpace', 'Free space')]
])

/** Message kinds, which providers aggregate; tools, files and servers send no id and keep their names. */
const CHILD_LABELS = new Map<string, (t: Translate) => string>([
  [
    'user_messages',
    (t) => t('components.native-chat.contextUsage.children.userMessages', 'User messages')
  ],
  [
    'assistant_messages',
    (t) => t('components.native-chat.contextUsage.children.assistantMessages', 'Assistant replies')
  ],
  [
    'system_messages',
    (t) => t('components.native-chat.contextUsage.children.systemMessages', 'System messages')
  ],
  ['tool_calls', (t) => t('components.native-chat.contextUsage.children.toolCalls', 'Tool calls')],
  [
    'tool_results',
    (t) => t('components.native-chat.contextUsage.children.toolResults', 'Tool results')
  ],
  [
    'attachments',
    (t) => t('components.native-chat.contextUsage.children.attachments', 'Attachments')
  ],
  [
    'checkpoints',
    (t) => t('components.native-chat.contextUsage.children.checkpoints', 'Compaction checkpoints')
  ],
  [
    'other_steps',
    (t) => t('components.native-chat.contextUsage.children.otherSteps', 'Other steps')
  ]
])

export function contextUsageRowLabel(row: ContextUsageRow, t: Translate): string {
  return (row.id ? CATEGORY_LABELS.get(row.id)?.(t) : undefined) ?? row.name
}

export function contextUsageChildLabel(child: AgentSessionContextUsageChild, t: Translate): string {
  return (child.id ? CHILD_LABELS.get(child.id)?.(t) : undefined) ?? child.name
}

export const CONTEXT_SLOT_COLOR: Record<ContextUsageSlot, string> = {
  messages: 'bg-context-messages',
  'system-prompt': 'bg-context-system-prompt',
  'system-tools': 'bg-context-system-tools',
  skills: 'bg-context-skills',
  rules: 'bg-context-rules',
  agents: 'bg-context-agents',
  plugins: 'bg-context-plugins',
  other: 'bg-context-other',
  mcp: 'bg-context-mcp'
}

/** One decimal below 100; whole numbers past it, where the fraction says nothing. */
export function formatContextPercent(percentage: number): string {
  const rounded = Math.round(percentage * 10) / 10
  return rounded >= 100 ? String(Math.round(rounded)) : rounded.toFixed(1)
}
