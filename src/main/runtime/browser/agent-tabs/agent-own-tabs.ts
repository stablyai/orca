import { BoundedMap } from '#shared/collections/bounded-map'
import type { BrowserTabInfo } from '#shared/browser/runtime/runtime-browser-contracts'

const MAX_AGENTS = 512
const MAX_OPENED_PAGES = 2048

export type AgentTab = {
  page: string
  /** Set on a popup: the tab the agent returns to when it closes. */
  opener?: string
  closed?: true
}

type AgentTabs = {
  byWorkspace: Map<string, AgentTab>
  /** Picked by page alone; its workspace is learned by the next command that names one. */
  unplaced: AgentTab | null
}

/** The tab each agent works in, per workspace, so a tab the user opens or selects never becomes it. */
export class AgentOwnTabs {
  private readonly agents = new BoundedMap<string, AgentTabs>({ maxEntries: MAX_AGENTS })
  /** Tabs agents opened; null when Orca can't tell which agent did. */
  private readonly openers = new BoundedMap<string, string | null>({
    maxEntries: MAX_OPENED_PAGES
  })

  tabIn(agent: string, workspace: string): AgentTab | undefined {
    return this.agents.get(agent)?.byWorkspace.get(workspace)
  }

  unplacedTab(agent: string): AgentTab | null {
    return this.agents.get(agent)?.unplaced ?? null
  }

  /** The agent opened or switched to this tab. */
  choose(agent: string, workspace: string | null, tab: AgentTab): void {
    const tabs = this.tabsOf(agent)
    if (workspace === null) {
      tabs.unplaced = tab
      return
    }
    tabs.byWorkspace.set(workspace, tab)
    // Older than this choice, so it must not replace it later.
    tabs.unplaced = null
  }

  /** The agent named this tab in a command: its own tab stays, or a look elsewhere would move it. */
  use(agent: string, workspace: string | null, tab: AgentTab): void {
    const tabs = this.tabsOf(agent)
    const own =
      workspace === null
        ? [tabs.unplaced, ...tabs.byWorkspace.values()].filter((entry) => entry !== null)
        : [tabs.unplaced ?? tabs.byWorkspace.get(workspace)].filter((entry) => entry !== undefined)
    if (own.length === 0 || own.some((entry) => entry.closed)) {
      this.choose(agent, workspace, tab)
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

  private tabsOf(agent: string): AgentTabs {
    let tabs = this.agents.get(agent)
    if (!tabs) {
      tabs = { byWorkspace: new Map(), unplaced: null }
      this.agents.set(agent, tabs)
    }
    return tabs
  }
}
