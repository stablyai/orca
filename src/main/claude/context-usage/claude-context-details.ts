import {
  MAX_CONTEXT_CATEGORY_ITEMS,
  MAX_CONTEXT_ITEM_TEXT_CHARS,
  type AgentSessionContextCategoryDetails,
  type AgentSessionContextDetails,
  type AgentSessionContextItem,
  type AgentSessionContextLabel
} from '../../../shared/agent-session/conversation-context/agent-session-context-details'
import { isRecord } from '#shared/validation/record'
import {
  claudeContextCategories,
  claudeContextReportFromControl,
  positiveCount
} from './claude-context-usage'

type Row = Record<string, unknown>

function rows(value: unknown): Row[] {
  return Array.isArray(value) ? value.filter(isRecord) : []
}

function text(value: unknown): string | undefined {
  const line = typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : ''
  return line ? line.slice(0, MAX_CONTEXT_ITEM_TEXT_CHARS) : undefined
}

function item(
  name: unknown,
  tokens: unknown,
  detail: { group?: unknown; source?: unknown } = {}
): AgentSessionContextItem[] {
  const label = text(name)
  const count = positiveCount(tokens)
  const group = text(detail.group)
  const source = text(detail.source)
  return label && count > 0
    ? [{ name: label, tokens: count, ...(group ? { group } : {}), ...(source ? { source } : {}) }]
    : []
}

/** English kept beside each id, for clients that don't know the id. */
const MESSAGE_LABELS: Readonly<Record<AgentSessionContextLabel, string>> = {
  toolResults: 'Tool results',
  toolCalls: 'Tool calls',
  assistantMessages: 'Assistant messages',
  userMessages: 'User messages'
}

function labelled(label: AgentSessionContextLabel, tokens: unknown): AgentSessionContextItem[] {
  return item(MESSAGE_LABELS[label], tokens).map((entry) => ({ ...entry, nameLabel: label }))
}

/** The per-name split where the CLI gives one, else the total, so no tokens are listed twice. */
function split(
  label: AgentSessionContextLabel,
  total: unknown,
  parts: Row[],
  key: string
): AgentSessionContextItem[] {
  const items = parts.flatMap((part) =>
    item(part.name, part[key], { group: MESSAGE_LABELS[label] }).map((entry) => ({
      ...entry,
      groupLabel: label
    }))
  )
  return items.length > 0 ? items : labelled(label, total)
}

/** Attachments are left out: the CLI's count includes hook output and snapshots it never sends. */
function messageItems(value: unknown): AgentSessionContextItem[] {
  if (!isRecord(value)) {
    return []
  }
  const tools = rows(value.toolCallsByType)
  return [
    ...split('toolResults', value.toolResultTokens, tools, 'resultTokens'),
    ...split('toolCalls', value.toolCallTokens, tools, 'callTokens'),
    ...labelled('assistantMessages', value.assistantMessageTokens),
    ...labelled('userMessages', value.userMessageTokens)
  ]
}

function mcpToolItems(report: Row, loaded: boolean): AgentSessionContextItem[] {
  return rows(report.mcpTools)
    .filter((tool) => (tool.isLoaded !== false) === loaded)
    .flatMap((tool) => {
      // The heading already names the server.
      const name = text(tool.name)?.replace(`mcp__${text(tool.serverName)}__`, '')
      return item(name, tool.tokens, { group: tool.serverName })
    })
}

const ITEMS_BY_CATEGORY: Readonly<Record<string, (report: Row) => AgentSessionContextItem[]>> = {
  system_prompt: (report) =>
    rows(report.systemPromptSections).flatMap((row) => item(row.name, row.tokens)),
  system_tools: (report) => rows(report.systemTools).flatMap((row) => item(row.name, row.tokens)),
  system_tools_deferred: (report) =>
    rows(report.deferredBuiltinTools)
      .filter((row) => row.isLoaded !== true)
      .flatMap((row) => item(row.name, row.tokens)),
  mcp_tools: (report) => mcpToolItems(report, true),
  mcp_tools_deferred: (report) => mcpToolItems(report, false),
  mcp_instructions: (report) =>
    rows(report.mcpInstructions).flatMap((row) => item(row.serverName, row.tokens)),
  custom_agents: (report) =>
    rows(report.agents).flatMap((row) => item(row.agentType, row.tokens, { source: row.source })),
  memory_files: (report) =>
    rows(report.memoryFiles).flatMap((row) => item(row.path, row.tokens, { source: row.type })),
  skills: (report) =>
    rows(isRecord(report.skills) ? report.skills.skillFrontmatter : null).flatMap((row) =>
      item(row.name, row.tokens, { source: row.pluginName ?? row.source })
    ),
  messages: (report) => messageItems(report.messageBreakdown)
}

/** CLIs before category ids are matched on the English name, which spells the same id. */
function categoryId(id: string | null, name: string): string {
  return (
    id ??
    name
      .toLowerCase()
      .replace(/[^a-z]+/gu, '_')
      .replace(/_$/u, '')
  )
}

/** Claude's `/context` answer with what each category holds. */
export function claudeContextDetailsFromControl(
  value: unknown,
  capturedAt: number
): AgentSessionContextDetails | null {
  const report = claudeContextReportFromControl(value, capturedAt)
  if (!report || !isRecord(value)) {
    return null
  }
  // The CLI can repeat a category name; only its first row lists the items.
  const listed = new Set<string>()
  const categories = claudeContextCategories(value).map(
    (category): AgentSessionContextCategoryDetails => {
      const key = categoryId(category.id ?? null, category.name)
      const read = Object.hasOwn(ITEMS_BY_CATEGORY, key) ? ITEMS_BY_CATEGORY[key] : undefined
      if (!read || listed.has(key)) {
        return category
      }
      listed.add(key)
      const items = read(value).sort((left, right) => right.tokens - left.tokens)
      const more = items.length - MAX_CONTEXT_CATEGORY_ITEMS
      return {
        ...category,
        ...(items.length > 0 ? { items: items.slice(0, MAX_CONTEXT_CATEGORY_ITEMS) } : {}),
        ...(more > 0 ? { moreItems: more } : {}),
        // The CLI sizes these from their text, but the category from the API's count.
        ...(key === 'messages' && items.length > 0 ? { itemsEstimated: true } : {})
      }
    }
  )
  return { ...report, categories }
}
