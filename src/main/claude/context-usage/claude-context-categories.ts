import {
  boundContextCategories,
  MAX_CONTEXT_CATEGORIES,
  MAX_CONTEXT_CATEGORY_NAME_CHARS,
  type AgentSessionContextUsageCategory,
  type AgentSessionContextUsageChild
} from '../../../shared/agent-session/conversation-context/agent-session-context-usage'

type Fields = Record<string, unknown>

function record(value: unknown): value is Fields {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : ''
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0
}

function namedChildren(
  value: unknown,
  nameOf: (item: Fields) => string
): AgentSessionContextUsageChild[] {
  if (!Array.isArray(value)) {
    return []
  }
  return value.filter(record).flatMap((item) => {
    const name = nameOf(item)
    const tokens = count(item.tokens)
    return name && tokens ? [{ name, tokens }] : []
  })
}

function messageChildren(raw: unknown): AgentSessionContextUsageChild[] {
  if (!record(raw)) {
    return []
  }
  return [
    { id: 'tool_calls', name: 'Tool calls', tokens: count(raw.toolCallTokens) },
    { id: 'tool_results', name: 'Tool results', tokens: count(raw.toolResultTokens) },
    { id: 'attachments', name: 'Attachments', tokens: count(raw.attachmentTokens) },
    {
      id: 'assistant_messages',
      name: 'Assistant replies',
      tokens: count(raw.assistantMessageTokens)
    },
    { id: 'user_messages', name: 'User messages', tokens: count(raw.userMessageTokens) },
    {
      id: 'other_steps',
      name: 'Other steps',
      tokens: count(raw.redirectedContextTokens) + count(raw.unattributedTokens)
    }
  ]
}

function children(id: string | undefined, source: Fields): AgentSessionContextUsageChild[] {
  if (!id) {
    return []
  }
  switch (id) {
    case 'memory_files':
      return namedChildren(source.memoryFiles, (item) =>
        text(item.path).split(/[\\/]/u).filter(Boolean).slice(-2).join('/')
      )
    case 'mcp_tools': {
      const servers = new Map<string, number>()
      const tools = namedChildren(source.mcpTools, (item) =>
        item.isLoaded === false ? '' : text(item.serverName)
      )
      for (const { name, tokens } of tools) {
        servers.set(name, (servers.get(name) ?? 0) + tokens)
      }
      return Array.from(servers, ([name, tokens]) => ({ name, tokens }))
    }
    case 'mcp_instructions':
      return namedChildren(source.mcpInstructions, (item) => text(item.serverName))
    case 'custom_agents':
      return namedChildren(source.agents, (item) => text(item.agentType))
    case 'skills':
      return namedChildren(
        record(source.skills) ? source.skills.skillFrontmatter : undefined,
        (item) => {
          const name = text(item.name)
          const plugin = text(item.pluginName)
          return plugin && name ? `${name} (${plugin})` : name
        }
      )
    case 'system_tools':
      return namedChildren(source.systemTools, (item) => text(item.name))
    case 'system_prompt':
      return namedChildren(source.systemPromptSections, (item) => text(item.name))
    case 'messages':
      return messageChildren(source.messageBreakdown)
    default:
      return []
  }
}

const knownIds = new Set([
  'system_prompt',
  'system_tools',
  'system_tools_deferred',
  'mcp_tools',
  'mcp_tools_deferred',
  'mcp_instructions',
  'custom_agents',
  'memory_files',
  'user_rules',
  'subagents',
  'other',
  'skills',
  'messages',
  'autocompact_buffer',
  'compact_buffer',
  'free_space'
])

function categoryId(entry: Fields, name: string): string | undefined {
  const id = text(entry.id) || name.toLowerCase().replaceAll(' ', '_')
  if (entry.kind === 'free') {
    return 'free_space'
  }
  if (entry.kind === 'buffer') {
    return id === 'autocompact_buffer' ? id : 'compact_buffer'
  }
  return knownIds.has(id) ? id : undefined
}

export function claudeContextCategories(source: Fields): AgentSessionContextUsageCategory[] {
  const categories: AgentSessionContextUsageCategory[] = []
  if (!Array.isArray(source.categories)) {
    return categories
  }
  for (const entry of source.categories) {
    if (categories.length >= MAX_CONTEXT_CATEGORIES) {
      break
    }
    if (
      !record(entry) ||
      entry.id === 'plugins' ||
      typeof entry.tokens !== 'number' ||
      !Number.isFinite(entry.tokens) ||
      entry.tokens < 0
    ) {
      continue
    }
    const name = text(entry.name)
    if (
      !name ||
      name.length > MAX_CONTEXT_CATEGORY_NAME_CHARS ||
      name.toLowerCase() === 'plugins'
    ) {
      continue
    }
    const id = categoryId(entry, name)
    const deferred =
      entry.kind === 'deferred' ||
      (entry.kind === undefined &&
        (entry.isDeferred === true ||
          entry.id === 'mcp_tools_deferred' ||
          entry.id === 'system_tools_deferred'))
    categories.push({
      id,
      name,
      tokens: entry.tokens,
      ...(deferred ? { deferred: true } : { children: children(id, source) })
    })
  }
  return boundContextCategories(categories)
}
