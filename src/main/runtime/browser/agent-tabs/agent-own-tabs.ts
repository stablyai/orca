import { BoundedMap } from '#shared/collections/bounded-map'
import type { BrowserTabInfo } from '#shared/browser/runtime/runtime-browser-contracts'

const MAX_AGENTS = 512
const MAX_OPENED_PAGES = 2048

export type AgentTab = {
  page: string
  /** Null when the page belongs to no workspace Orca can name. */
  workspace: string | null
  /** Set on a popup: the tab the agent returns to when it closes. */
  opener?: string
  closed?: true
  /** When the agent chose it; 0 for a tab it only used. */
  order: number
}

type AgentTabs = {
  byWorkspace: Map<string, AgentTab>
  /** For commands that name no workspace. */
  latest: AgentTab | null
  choices: number
  /** The page whose snapshot the agent's element refs came from. */
  refsPage: string | null
  /** Pages the agent named, looked up once each. */
  named: BoundedMap<string, AgentTab>
}

/** The tab each agent works in, per workspace, so a tab the user opens or selects never becomes it. */
export class AgentOwnTabs {
  private readonly agents = new BoundedMap<string, AgentTabs>({ maxEntries: MAX_AGENTS })
  /** Tabs agents opened; null when Orca can't tell which agent did. */
  private readonly openers = new BoundedMap<string, string | null>({
    maxEntries: MAX_OPENED_PAGES
  })

  of(agent: string): AgentTabs {
    let tabs = this.agents.get(agent)
    if (!tabs) {
      tabs = {
        byWorkspace: new Map(),
        latest: null,
        choices: 0,
        refsPage: null,
        named: new BoundedMap({ maxEntries: 64 })
      }
      this.agents.set(agent, tabs)
    }
    return tabs
  }

  tabIn(agent: string, workspace: string | null): AgentTab | null {
    const tabs = this.of(agent)
    return workspace === null ? tabs.latest : (tabs.byWorkspace.get(workspace) ?? null)
  }

  /** The agent opened or switched to this tab. Its lookup may end after a later choice, which stays. */
  choose(agent: string, tab: AgentTab): void {
    const tabs = this.of(agent)
    if (!tabs.latest || tabs.latest.order <= tab.order) {
      tabs.latest = tab
    }
    if (tab.workspace !== null && (tabs.byWorkspace.get(tab.workspace)?.order ?? 0) <= tab.order) {
      tabs.byWorkspace.set(tab.workspace, tab)
    }
  }

  /** The agent named this tab in a command: a tab it already has stays, or a look elsewhere would move it. */
  use(agent: string, tab: AgentTab): void {
    const tabs = this.of(agent)
    if (!tabs.latest || tabs.latest.closed) {
      tabs.latest = tab
    }
    if (tab.workspace !== null) {
      const own = tabs.byWorkspace.get(tab.workspace)
      if (!own || own.closed) {
        tabs.byWorkspace.set(tab.workspace, tab)
      }
    }
  }

  noteOpened(browserPageId: string, agent: string | null): void {
    this.openers.set(browserPageId, agent)
  }

  openedBy(browserPageId: string, agent: string | null): BrowserTabInfo['openedBy'] {
    if (!this.openers.has(browserPageId)) {
      return undefined
    }
    return agent !== null && this.openers.peek(browserPageId) === agent ? 'you' : 'agent'
  }
}
