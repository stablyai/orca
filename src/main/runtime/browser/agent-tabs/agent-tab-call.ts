import { BrowserError } from '../../../browser/browser-error'
import { runWithImpliedPage } from '../../../browser/agent-browser/session-routing/implied-page'
import { BrowserClientAutomationMethod } from '#shared/browser/client-hosting/browser-client-automation-protocol'
import { isPlainRecord } from '#shared/validation/plain-record'
import type { AgentOwnTabs, AgentTab } from './agent-own-tabs'

type TabTarget = { page?: string; worktree?: string }
type TabRow = Record<string, unknown>

export type AgentTabCall = {
  method: string
  params: unknown
  /** Null when Orca can't tell which agent called; its commands then follow the workspace's tab. */
  agent: string | null
  invoke(params: unknown): Promise<unknown>
  showTab(params: { page: string; worktree?: string }): Promise<TabRow>
  currentTab(params: { worktree: string }): Promise<TabRow>
  workspaceIdOf(selector: string): Promise<string>
}

const TAB_METHODS_ON_ONE_PAGE: ReadonlySet<string> = new Set([
  'browser.tabClose',
  'browser.tabSetProfile',
  'browser.tabProfileShow',
  'browser.tabProfileClone'
])
const OPENS_TAB: ReadonlySet<string> = new Set(['browser.tabCreate', 'browser.tabProfileClone'])
// A command that names no workspace; kept apart from the workspaces' own tabs.
const NO_WORKSPACE = ''

/** Runs an agent's browser command on the tab that agent works in, whatever the user has opened since. */
export async function runInAgentTab(tabs: AgentOwnTabs, call: AgentTabCall): Promise<unknown> {
  const { agent, method } = call
  const params = isPlainRecord(call.params) ? call.params : {}
  const target: TabTarget = { page: text(params.page), worktree: text(params.worktree) }
  if (agent === null) {
    const result = await call.invoke(call.params)
    noteOpened(tabs, method, result, null)
    return method === 'browser.tabList' ? markRows(tabs, result, null, undefined) : result
  }
  let workspace: string | null
  try {
    workspace = target.worktree === undefined ? null : await call.workspaceIdOf(target.worktree)
  } catch {
    // The command itself reports a selector that names nothing.
    return call.invoke(call.params)
  }
  const own = new OwnTab(tabs, call, agent, workspace, target.worktree)

  if (method === 'browser.tabList') {
    const result = await call.invoke(call.params)
    return markRows(tabs, result, agent, own.listed(result))
  }
  if (method === 'browser.tabCurrent') {
    const tab = await own.find()
    return tab ? { tab: await own.show(tab) } : call.invoke(call.params)
  }
  const onOnePage =
    TAB_METHODS_ON_ONE_PAGE.has(method) || BrowserClientAutomationMethod.safeParse(method).success
  const pageless = onOnePage && target.page === undefined && params.index === undefined
  const result = pageless ? await own.run(params) : await call.invoke(call.params)
  noteOpened(tabs, method, result, agent)
  if (OPENS_TAB.has(method) || method === 'browser.tabSwitch') {
    const page = isPlainRecord(result) ? text(result.browserPageId) : undefined
    if (page) {
      tabs.choose(agent, workspace, await own.describe(page))
    }
  } else if (onOnePage && target.page !== undefined && method !== 'browser.tabClose') {
    tabs.use(agent, workspace, await own.describe(target.page))
  }
  return result
}

/** One agent's tab for one command. */
class OwnTab {
  private readonly key: string

  constructor(
    private readonly tabs: AgentOwnTabs,
    private readonly call: AgentTabCall,
    private readonly agent: string,
    workspace: string | null,
    private readonly worktree: string | undefined
  ) {
    this.key = workspace ?? NO_WORKSPACE
  }

  async find(): Promise<AgentTab | undefined> {
    const unplaced = this.tabs.unplacedTab(this.agent)
    if (unplaced && !(await this.isElsewhere(unplaced))) {
      this.tabs.choose(this.agent, this.key, unplaced)
    }
    const tab = this.tabs.tabIn(this.agent, this.key)
    // A closed popup hands the agent back to the tab that opened it.
    if (tab?.opener && !(await this.exists({ page: tab.page }))) {
      this.tabs.choose(this.agent, this.key, { page: tab.opener })
      return this.tabs.tabIn(this.agent, this.key)
    }
    return tab
  }

  async run(params: Record<string, unknown>): Promise<unknown> {
    const tab = await this.find()
    if (tab) {
      return this.reportingClose(tab, () => this.invokeOn(tab, params))
    }
    // Unscoped commands keep the engine's own refusal to guess between workspaces.
    const current = this.worktree
      ? await this.call.currentTab({ worktree: this.worktree }).catch(() => null)
      : null
    const page = current && text(current.browserPageId)
    if (!current || !page) {
      return this.call.invoke(this.call.params)
    }
    const adopted = agentTab(page, current)
    const result = await this.invokeOn(adopted, params)
    this.tabs.choose(this.agent, this.key, adopted)
    return result
  }

  async show(tab: AgentTab): Promise<TabRow> {
    const row = await this.reportingClose(tab, () => this.call.showTab({ page: tab.page }))
    return { ...row, active: true, ...openedBy(this.tabs, tab.page, this.agent) }
  }

  /** Only a popup has an opener to return to, so only a popup is looked up. */
  async describe(page: string): Promise<AgentTab> {
    if (!page.startsWith('popup-')) {
      return { page }
    }
    return agentTab(page, await this.call.showTab({ page }).catch(() => ({})))
  }

  /** The agent's tab as `tab list` shows it: not yet placed ones count only where they are listed. */
  listed(result: unknown): AgentTab | undefined {
    const unplaced = this.tabs.unplacedTab(this.agent)
    return unplaced && rowsOf(result).some((row) => names(row, unplaced.page))
      ? unplaced
      : this.tabs.tabIn(this.agent, this.key)
  }

  private invokeOn(tab: AgentTab, params: Record<string, unknown>): Promise<unknown> {
    return runWithImpliedPage(() => this.call.invoke({ ...params, page: tab.page }))
  }

  private async reportingClose<T>(tab: AgentTab, work: () => Promise<T>): Promise<T> {
    try {
      const result = await work()
      delete tab.closed
      return result
    } catch (error) {
      if (!isTabGone(error)) {
        throw error
      }
      tab.closed = true
      throw new BrowserError(
        'browser_tab_not_found',
        `The browser tab you were using (page ${tab.page}) was closed, and Orca did not move you to another one. Open your own with \`orca browser tab create --url <url>\`, or pick one from \`orca browser tab list\` with \`orca browser tab switch --page <browserPageId>\`.`
      )
    }
  }

  private async isElsewhere(tab: AgentTab): Promise<boolean> {
    return (
      this.worktree !== undefined &&
      !(await this.exists({ page: tab.page, worktree: this.worktree })) &&
      (await this.exists({ page: tab.page }))
    )
  }

  private async exists(target: { page: string; worktree?: string }): Promise<boolean> {
    try {
      await this.call.showTab(target)
      return true
    } catch (error) {
      // Any other failure is the command's own to report.
      return !isTabGone(error)
    }
  }
}

function agentTab(page: string, row: TabRow): AgentTab {
  const opener = text(row.openerBrowserPageId)
  return opener ? { page, opener } : { page }
}

function noteOpened(
  tabs: AgentOwnTabs,
  method: string,
  result: unknown,
  agent: string | null
): void {
  const page = OPENS_TAB.has(method) && isPlainRecord(result) && text(result.browserPageId)
  if (page) {
    tabs.noteOpened(page, agent)
  }
}

function markRows(
  tabs: AgentOwnTabs,
  result: unknown,
  agent: string | null,
  own: AgentTab | undefined
): unknown {
  if (!isPlainRecord(result) || !Array.isArray(result.tabs)) {
    return result
  }
  return {
    ...result,
    tabs: rowsOf(result).map((row) => ({
      ...row,
      ...openedBy(tabs, text(row.browserPageId), agent),
      ...(own ? { active: names(row, own.page) } : {})
    }))
  }
}

function openedBy(tabs: AgentOwnTabs, page: string | undefined, agent: string | null): TabRow {
  const opener = page && tabs.openedBy(page, agent)
  return opener ? { openedBy: opener } : {}
}

function rowsOf(result: unknown): TabRow[] {
  return isPlainRecord(result) && Array.isArray(result.tabs)
    ? result.tabs.filter(isPlainRecord)
    : []
}

/** A page is also named by the copied id of the tab showing it. */
function names(row: TabRow, page: string): boolean {
  return row.browserPageId === page || row.unifiedTabId === page
}

function isTabGone(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'browser_tab_not_found'
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}
