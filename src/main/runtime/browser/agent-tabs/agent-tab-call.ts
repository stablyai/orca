import { BrowserError } from '../../../browser/browser-error'
import { BrowserClientAutomationMethod } from '#shared/browser/client-hosting/browser-client-automation-protocol'
import { isPlainRecord } from '#shared/validation/plain-record'
import type { AgentOwnTabs, AgentTab } from './agent-own-tabs'
import { assertRefsFromPage, handsOutRefs, UNKNOWN_REFS_PAGE } from './agent-ref-page'

type TabTarget = { page?: string; worktree?: string }
type TabRow = Record<string, unknown>

type AgentTabCall = {
  method: string
  params: unknown
  /** Null when Orca can't tell which agent called; its commands then follow the workspace's tab. */
  agent: string | null
  invoke(params: unknown): Promise<unknown>
  showTab(params: { page: string; worktree?: string }): Promise<TabRow>
  listTabs(params: { worktree: string }): Promise<unknown>
  workspaceIdOf(selector: string): Promise<string>
}

const TAB_METHODS_ON_ONE_PAGE: ReadonlySet<string> = new Set([
  'browser.tabAnnotations',
  'browser.tabClose',
  'browser.tabProfileClone',
  'browser.tabProfileShow',
  'browser.tabSetProfile'
])
const OPENS_TAB: ReadonlySet<string> = new Set(['browser.tabCreate', 'browser.tabProfileClone'])
// Reading a user's notes on a tab, or closing it, is not working in it.
const NOT_WORK_IN_TAB: ReadonlySet<string> = new Set(['browser.tabAnnotations', 'browser.tabClose'])

/** Runs an agent's browser command on the tab that agent works in, whatever the user has opened since. */
export async function runInAgentTab(tabs: AgentOwnTabs, call: AgentTabCall): Promise<unknown> {
  const { agent, method } = call
  const params = isPlainRecord(call.params) ? call.params : {}
  const target: TabTarget = { page: text(params.page), worktree: text(params.worktree) }
  if (agent === null) {
    const result = await call.invoke(call.params)
    noteOpened(tabs, method, result, null)
    return method === 'browser.tabList' ? markRows(tabs, result, null, null) : result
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
    return markRows(tabs, result, agent, own)
  }
  if (method === 'browser.tabCurrent') {
    const tab = await own.find()
    return tab ? { tab: await own.show(tab) } : call.invoke(call.params)
  }
  const onOnePage =
    TAB_METHODS_ON_ONE_PAGE.has(method) || BrowserClientAutomationMethod.safeParse(method).success
  if (onOnePage && target.page === undefined && params.index === undefined) {
    const result = await own.run(params)
    await own.noteOpenedTab(result)
    return result
  }
  const result = await call.invoke(call.params)
  await own.noteOpenedTab(result)
  if (onOnePage && target.page !== undefined && !NOT_WORK_IN_TAB.has(method)) {
    const tab = await own.named(answeredPage(result) ?? target.page)
    tabs.use(agent, tab)
    own.noteRefs(result, tab.page)
  }
  return result
}

/** One agent's tab for one command. */
class OwnTab {
  constructor(
    private readonly tabs: AgentOwnTabs,
    private readonly call: AgentTabCall,
    private readonly agent: string,
    private readonly workspace: string | null,
    private readonly worktree: string | undefined
  ) {}

  async find(listed?: TabRow[]): Promise<AgentTab | null> {
    const tab = this.tabs.tabIn(this.agent, this.workspace)
    if (
      tab?.opener &&
      listed &&
      (listed.some((row) => row.browserPageId === tab.page) ||
        !listed.some((row) => row.browserPageId === tab.opener))
    ) {
      return tab
    }
    // A closed popup hands the agent back to the tab that opened it.
    if (tab?.opener && !(await this.isOpen(tab.page))) {
      const opener: AgentTab = {
        page: tab.opener,
        workspace: tab.workspace,
        order: tab.order
      }
      if (!listed) {
        this.tabs.choose(this.agent, opener)
      }
      return opener
    }
    return tab
  }

  async run(params: Record<string, unknown>): Promise<unknown> {
    const tab = (await this.find()) ?? (await this.adoptCurrent())
    if (!tab) {
      const result = await this.call.invoke(this.call.params)
      this.noteRefs(result, UNKNOWN_REFS_PAGE)
      return result
    }
    assertRefsFromPage(params, this.tabs.of(this.agent).refsPage, tab.page)
    const result = await this.reportingClose(tab, () =>
      this.call.invoke({ ...params, page: tab.page })
    )
    this.noteRefs(result, tab.page)
    return result
  }

  async show(tab: AgentTab): Promise<TabRow> {
    const row = await this.reportingClose(tab, () => this.call.showTab({ page: tab.page }))
    return { ...row, active: true, ...openedBy(this.tabs, tab.page, this.agent) }
  }

  /** The tab a page id, or the copied id of the tab showing it, stands for. */
  async named(page: string): Promise<AgentTab> {
    const { named } = this.tabs.of(this.agent)
    const known = named.get(page)
    if (known) {
      return { ...known }
    }
    const row = await this.call.showTab({ page }).catch(() => null)
    if (!row) {
      return { page, workspace: this.workspace, order: 0 }
    }
    const tab = agentTab(text(row.browserPageId) ?? page, row, this.workspace)
    // A copied tab id shows another page once that tab's active page changes.
    if (tab.page === page) {
      named.set(page, { ...tab })
    }
    return tab
  }

  /** A tab this command opened or switched to is where the agent works next. */
  async noteOpenedTab(result: unknown): Promise<void> {
    const { method } = this.call
    noteOpened(this.tabs, method, result, this.agent)
    if (OPENS_TAB.has(method) || method === 'browser.tabSwitch') {
      const page = answeredPage(result)
      if (page) {
        const order = ++this.tabs.of(this.agent).choices
        const tab = await this.named(page)
        const workspace = this.workspace ?? tab.workspace
        this.tabs.choose(this.agent, { ...tab, workspace, order })
      }
    }
  }

  noteRefs(result: unknown, page: string): void {
    if (handsOutRefs(result)) {
      this.tabs.of(this.agent).refsPage = answeredPage(result) ?? page
    }
  }

  /** Taken before the command runs: one that fails halfway has still acted there. */
  private async adoptCurrent(): Promise<AgentTab | null> {
    // Unscoped commands keep the engine's own refusal to guess between workspaces.
    if (this.worktree === undefined) {
      return null
    }
    const rows = rowsOf(await this.call.listTabs({ worktree: this.worktree }).catch(() => null))
    // The workspace's active tab may be another agent's, so the user's own comes first.
    const row = rows.find((tab) => tab.userCurrent === true) ?? rows.find((tab) => tab.active)
    const page = row && text(row.browserPageId)
    if (!row || !page) {
      return null
    }
    const chosenMeanwhile = this.tabs.tabIn(this.agent, this.workspace)
    if (chosenMeanwhile) {
      return chosenMeanwhile
    }
    // Filed where this command looked, or the next one would not find it.
    const tab = { ...agentTab(page, row, this.workspace), workspace: this.workspace }
    this.tabs.use(this.agent, tab)
    return tab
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

  private async isOpen(page: string): Promise<boolean> {
    try {
      await this.call.showTab({ page })
      return true
    } catch (error) {
      // Any other failure is the command's own to report.
      return !isTabGone(error)
    }
  }
}

function agentTab(page: string, row: TabRow, fallbackWorkspace: string | null): AgentTab {
  const opener = text(row.openerBrowserPageId)
  return {
    page,
    order: 0,
    workspace: text(row.worktreeId) ?? fallbackWorkspace,
    ...(opener ? { opener } : {})
  }
}

function noteOpened(
  tabs: AgentOwnTabs,
  method: string,
  result: unknown,
  agent: string | null
): void {
  // `open-url` shows the user a page, so it never becomes the tab the agent works in.
  const opens = OPENS_TAB.has(method) || method === 'browser.openUrl'
  const page = opens && answeredPage(result)
  if (page) {
    tabs.noteOpened(page, agent)
  }
  for (const opened of tabsOpenedByPage(result)) {
    tabs.noteOpened(opened, agent)
  }
}

/** Tabs a page opened while the agent acted on it, such as a link clicked into a new tab. */
function tabsOpenedByPage(result: unknown): string[] {
  const effects = isPlainRecord(result) ? result.effects : undefined
  const opened: unknown = isPlainRecord(effects) ? effects.newTabs : undefined
  return Array.isArray(opened)
    ? opened.flatMap((tab) => (isPlainRecord(tab) ? (text(tab.browserPageId) ?? []) : []))
    : []
}

async function markRows(
  tabs: AgentOwnTabs,
  result: unknown,
  agent: string | null,
  own: OwnTab | null
): Promise<unknown> {
  if (!isPlainRecord(result) || !Array.isArray(result.tabs)) {
    return result
  }
  const rows = rowsOf(result)
  const tab = await own?.find(rows)
  return {
    ...result,
    tabs: rows.map((row) => ({
      ...row,
      ...openedBy(tabs, text(row.browserPageId), agent),
      ...(tab ? { active: row.browserPageId === tab.page } : {})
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

function answeredPage(result: unknown): string | undefined {
  return isPlainRecord(result) ? text(result.browserPageId) : undefined
}

function isTabGone(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'browser_tab_not_found'
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}
