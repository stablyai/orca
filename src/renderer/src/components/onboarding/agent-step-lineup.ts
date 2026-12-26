import type { AgentCatalogEntry } from '@/lib/agent-catalog/agent-catalog'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { visibleWithOverflow } from '../../../../shared/list-overflow'

// Fallback cap when none of the featured agents are installed; the rest fold behind "Show more".
const FEATURED_AGENT_LIMIT = 6
// Product-picked lineup, in display order; only installed ones show up top.
const FEATURED_AGENT_ORDER: readonly TuiAgent[] = [
  'claude',
  'codex',
  'antigravity',
  'grok',
  'opencode2',
  'pi',
  'omp',
  'copilot',
  'cursor'
]

function featuredRank(id: TuiAgent): number {
  const rank = FEATURED_AGENT_ORDER.indexOf(id)
  return rank === -1 ? FEATURED_AGENT_ORDER.length : rank
}

function isPriorityFeatured(agent: AgentCatalogEntry): boolean {
  return FEATURED_AGENT_ORDER.includes(agent.id)
}

type AgentStepSections = {
  chatSection: AgentCatalogEntry[]
  terminalSection: AgentCatalogEntry[]
  /** Candidates for the top grid, before the lineup is picked. */
  featured: AgentCatalogEntry[]
  /** Catalog agents in no section. */
  fallbackRest: AgentCatalogEntry[]
}

export function agentStepSections({
  agentCatalog,
  detected,
  chatAgents,
  opensAsChat,
  chatMode,
  noChatAgents
}: {
  agentCatalog: readonly AgentCatalogEntry[]
  detected: readonly AgentCatalogEntry[]
  chatAgents: readonly TuiAgent[]
  opensAsChat: (id: TuiAgent) => boolean
  chatMode: boolean
  noChatAgents: boolean
}): AgentStepSections {
  const detectedIds = new Set(detected.map((agent) => agent.id))
  // Without a chat-capable agent installed, Chat UI users see which ones to install.
  const worksInChat = noChatAgents
    ? agentCatalog.filter((agent) => chatAgents.includes(agent.id) && !detectedIds.has(agent.id))
    : []
  const chatSection = chatMode
    ? noChatAgents
      ? worksInChat
      : detected.filter((agent) => opensAsChat(agent.id))
    : []
  const terminalSection = chatMode ? detected.filter((agent) => !opensAsChat(agent.id)) : []
  const primary = chatMode
    ? []
    : detected.length > 0
      ? detected
      : agentCatalog
          .filter(isPriorityFeatured)
          .sort((a, b) => featuredRank(a.id) - featuredRank(b.id))
  const listed = [...primary, ...chatSection, ...terminalSection]
  const listedIds = new Set(listed.map((agent) => agent.id))
  return {
    chatSection,
    terminalSection,
    // Installed agents share one list, chat-capable first; terminal-only tiles say so on the tile.
    featured: noChatAgents ? [] : listed,
    fallbackRest: agentCatalog.filter((agent) => !listedIds.has(agent.id))
  }
}

/** Splits the featured agents into the tiles shown up top and those left for the overflow list. */
export function agentStepFeaturedPicks({
  featured,
  chatSection,
  hasDetected,
  chatMode,
  opensAsChat,
  pinnedInstalledId
}: Pick<AgentStepSections, 'featured' | 'chatSection'> & {
  hasDetected: boolean
  chatMode: boolean
  opensAsChat: (id: TuiAgent) => boolean
  pinnedInstalledId: string | null
}): { featuredShown: AgentCatalogEntry[]; featuredHidden: AgentCatalogEntry[] } {
  const isPinned = (agent: AgentCatalogEntry): boolean => agent.id === pinnedInstalledId
  // Uninstalled popular picks fall through to the capped overflow list below.
  const hasFeaturedInstalled = hasDetected && featured.some(isPriorityFeatured)
  const chatFallback = chatSection.some((agent) => isPriorityFeatured(agent) || isPinned(agent))
    ? undefined
    : chatSection[0]
  const featuredPicks = hasFeaturedInstalled
    ? featured
        .filter((agent) => isPriorityFeatured(agent) || isPinned(agent) || agent === chatFallback)
        .sort((a, b) => {
          if (chatMode) {
            const chatDelta = (opensAsChat(a.id) ? 0 : 1) - (opensAsChat(b.id) ? 0 : 1)
            if (chatDelta !== 0) {
              return chatDelta
            }
          }
          return featuredRank(a.id) - featuredRank(b.id)
        })
    : []
  const featuredShown =
    featuredPicks.length > 0
      ? featuredPicks
      : visibleWithOverflow(featured, FEATURED_AGENT_LIMIT, isPinned).visible
  const featuredShownIds = new Set(featuredShown.map((agent) => agent.id))
  return {
    featuredShown,
    featuredHidden: featured.filter((agent) => !featuredShownIds.has(agent.id))
  }
}
