import type {
  AgentSessionContextReport,
  AgentSessionContextUsageCategory
} from './agent-session-context-usage'

/** Most entries one category lists; the rest are counted in `moreItems`. */
export const MAX_CONTEXT_CATEGORY_ITEMS = 500
export const MAX_CONTEXT_ITEM_TEXT_CHARS = 1024

/** Labels Orca writes itself rather than the provider, so clients can translate them. */
export type AgentSessionContextLabel =
  | 'toolResults'
  | 'toolCalls'
  | 'assistantMessages'
  | 'userMessages'

/** One thing inside a category: a memory file, a tool, a skill. */
export type AgentSessionContextItem = {
  /** As the provider names it; a file is its path on the agent's machine. */
  name: string
  /** Set when `name` is Orca's English for this label. */
  nameLabel?: AgentSessionContextLabel
  tokens: number
  /** Items under one heading, e.g. an MCP server's tools. */
  group?: string
  /** Set when `group` is Orca's English for this label. */
  groupLabel?: AgentSessionContextLabel
  /** Where it comes from, as the provider says it, e.g. `plugin` or a plugin's name. */
  source?: string
}

export type AgentSessionContextCategoryDetails = AgentSessionContextUsageCategory & {
  /** Largest first; absent where the provider only counts the category. */
  items?: AgentSessionContextItem[]
  moreItems?: number
  /** The items are sized apart from the category, so they may not add up to it. */
  itemsEstimated?: true
}

export type AgentSessionContextDetails = Omit<AgentSessionContextReport, 'categories'> & {
  categories: AgentSessionContextCategoryDetails[]
}

/** `agentSession.contextReport`'s answer; only a running agent can list what fills its window. */
export type AgentSessionContextReportResult =
  | { status: 'ok'; details: AgentSessionContextDetails }
  | { status: 'not-running' }
  | { status: 'unsupported' }
  | { status: 'failed' }
