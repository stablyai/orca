import {
  isThreadPlaceSection,
  type AgentListGroupBy,
  type AgentListSection
} from './agent-list-model'
import { byStatusThenRecent, rowNeedsYou, type AgentListRow } from './agent-list-rows'

// The Agents tab's load order: how much of each section reaches the list before the user asks for more.
export const NEEDS_YOU_FIRST = 25
export const SECTION_FIRST = 10
export const GROUPS_OPEN_FIRST = 3
export const GROUPS_PER_PAGE = 20
/** One tap's worth: a "Show more", an opened section or group, a coordinator's workers, a search page. */
export const AGENT_LIST_PAGE = 25

export type AgentListWindowState = Readonly<{
  groupBy: AgentListGroupBy
  searching: boolean
  /** Rows handed over per section key, once the user asked for more. */
  shown: Readonly<Record<string, number>>
  groupsShown: number
  /** Workers handed over per coordinator row key, once the user asked for more. */
  workersShown: Readonly<Record<string, number>>
  /** The grouped view's default-open groups, latched when the view opened. */
  openByDefault: ReadonlySet<string>
  /** The user's explicit choice; undefined for untouched disclosures. */
  disclosure: (key: string) => boolean | undefined
}>

export type AgentListWindowItem =
  | Readonly<{ kind: 'row'; key: string; row: AgentListRow; workersOpen?: boolean }>
  | Readonly<{ kind: 'workers-more'; key: string; coordinator: string; remaining: number }>

export type AgentListWindowSection = Readonly<{
  key: string
  section: AgentListSection
  open: boolean
  /** Every top-level row in the section, shown or not. */
  total: number
  needsYou: number
  data: readonly AgentListWindowItem[]
  /** Top-level rows still behind "Show more"; 0 while closed. */
  remaining: number
  /** Where the next page counts from, so that it ends with a full page of hidden rows. */
  paged: number
  /** Where a header tap records its explicit choice; absent for headers with nothing to fold. */
  disclosureKey?: string
  /** None's rows say why they are there, so nothing heads them. */
  bare: boolean
  /** Paged past its first slice, with no header to fold it back by. */
  extended: boolean
}>

export type AgentListWindow = Readonly<{
  sections: readonly AgentListWindowSection[]
  groupsRemaining: number
}>

/** Whether the view is cut into the user's own groups rather than the list's fixed sections. */
export const isGroupedAgentList = (groupBy: AgentListGroupBy): boolean =>
  groupBy !== 'none' && groupBy !== 'status'

export function agentSectionDisclosureKey(groupBy: AgentListGroupBy, sectionKey: string): string {
  if (sectionKey === 'idle') {
    return `agents:idle:${groupBy}`
  }
  // Snoozed and Done are the same threads in every view.
  return sectionKey === 'snoozed' || sectionKey === 'thread-done'
    ? `agents:section:${sectionKey}`
    : `agents:section:${groupBy}:${sectionKey}`
}

export const agentWorkersDisclosureKey = (rowKey: string): string => `agents:workers:${rowKey}`

const ownCount = (
  counts: Readonly<Record<string, number>>,
  key: string,
  fallback: number
): number => (Object.hasOwn(counts, key) ? counts[key] : fallback)

/** The groups a grouped view opens with; latched so live reordering moves none. */
function defaultOpenGroups(sections: readonly AgentListSection[]): ReadonlySet<string> {
  const groups = sections.filter((section) => !isThreadPlaceSection(section))
  return new Set(groups.slice(0, GROUPS_OPEN_FIRST).map((section) => section.key))
}

function firstSlice(
  section: AgentListSection,
  grouped: boolean,
  openByDefault: ReadonlySet<string>
): { defaultOpen: boolean; first: number } {
  if (isThreadPlaceSection(section)) {
    return { defaultOpen: false, first: AGENT_LIST_PAGE }
  }
  // Pull request lanes are few and fixed, so all of them start open.
  if (grouped && section.kind !== 'pull-request') {
    // A group the user opens shows a full page; a default-open group only a preview.
    const latched = openByDefault.has(section.key)
    return { defaultOpen: latched, first: latched ? SECTION_FIRST : AGENT_LIST_PAGE }
  }
  // Everything else starts with SECTION_FIRST rows, so Snoozed and Done stay a flick away.
  const first =
    section.kind === 'needs-you'
      ? NEEDS_YOU_FIRST
      : section.kind === 'search' || section.kind === 'idle'
        ? AGENT_LIST_PAGE
        : SECTION_FIRST
  return { defaultOpen: section.kind !== 'idle', first }
}

/** What desktop marks on a row: any state but a read finish. */
const isNews = ({ dotState, thread, unread }: AgentListRow): boolean =>
  unread === true || thread?.state === 'woke' || (dotState !== 'done' && dotState !== 'idle')

/** The first `count` rows, and up to `extra` past them with news, as desktop keeps past its cut. Under a status
 *  the heading already tells the state, so only unread rows are news; Recent's says nothing of it. */
function cutRows(
  { kind, rows }: AgentListSection,
  count: number,
  extra: number,
  grouped: boolean
): readonly AgentListRow[] {
  if (kind === 'search' || isThreadPlaceSection({ kind }) || count === 0 || count >= rows.length) {
    return rows.slice(0, count)
  }
  const news = rows
    .slice(count)
    .filter(grouped || kind === 'recent' ? isNews : (row) => row.unread === true)
  const kept = new Set(news.length > extra ? news.sort(byStatusThenRecent).slice(0, extra) : news)
  return rows.filter((row, index) => index < count || kept.has(row))
}

function windowSection(
  section: AgentListSection,
  state: AgentListWindowState,
  grouped: boolean
): AgentListWindowSection {
  const { defaultOpen, first } = firstSlice(section, grouped, state.openByDefault)
  const bare =
    state.groupBy === 'none' && (section.kind === 'needs-you' || section.kind === 'recent')
  // Search, and an offline computer's empty section, have nothing to fold.
  const foldable = !bare && section.kind !== 'search' && section.rows.length > 0
  const disclosureKey = agentSectionDisclosureKey(state.groupBy, section.key)
  const open = !foldable || (state.disclosure(disclosureKey) ?? defaultOpen)
  const total = section.rows.length
  const count = open ? Math.min(total, ownCount(state.shown, section.key, first)) : 0
  const rows = cutRows(section, count, first, grouped)
  const kept = new Set(rows)
  const pageEnd = section.rows.filter((row) => !kept.has(row))[AGENT_LIST_PAGE - 1]
  const data: AgentListWindowItem[] = []
  for (const row of rows) {
    const workersOpen =
      row.workers.length > 0
        ? (state.disclosure(agentWorkersDisclosureKey(row.key)) ?? false)
        : undefined
    data.push({ kind: 'row', key: row.key, row, workersOpen })
    if (!workersOpen) {
      continue
    }
    const shownWorkers = ownCount(state.workersShown, row.key, AGENT_LIST_PAGE)
    for (const worker of row.workers.slice(0, shownWorkers)) {
      data.push({ kind: 'row', key: `${row.key}>${worker.key}`, row: worker })
    }
    if (row.workers.length > shownWorkers) {
      const remaining = row.workers.length - shownWorkers
      data.push({ kind: 'workers-more', key: `${row.key}>more`, coordinator: row.key, remaining })
    }
  }
  return {
    key: section.key,
    section,
    open,
    total,
    needsYou: grouped ? section.rows.filter(rowNeedsYou).length : 0,
    data,
    remaining: open ? total - rows.length : 0,
    paged: (pageEnd ? section.rows.indexOf(pageEnd) + 1 : total) - AGENT_LIST_PAGE,
    disclosureKey: foldable ? disclosureKey : undefined,
    bare,
    extended: bare && count > first
  }
}

/** What the list is handed: each section's first slice and a few rows with news past it, never a row under a closed header or a closed coordinator. */
export function buildAgentListWindow(
  sections: readonly AgentListSection[],
  state: AgentListWindowState
): AgentListWindow {
  const grouped = isGroupedAgentList(state.groupBy) && !state.searching
  const groups = sections.filter((section) => !isThreadPlaceSection(section))
  const listed = grouped ? groups.slice(0, state.groupsShown) : groups
  return {
    sections: [...listed, ...sections.filter(isThreadPlaceSection)].map((section) =>
      windowSection(section, state, grouped)
    ),
    groupsRemaining: groups.length - listed.length
  }
}

/** How far the user paged in one view. */
export type AgentListPaging = Readonly<{
  /** What the list shows: a change starts the counts over. */
  resetKey: string
  /** The same less the search text: a search and its clearing keep the latched groups. */
  latchKey: string
  shown: Readonly<Record<string, number>>
  groupsShown: number
  workersShown: Readonly<Record<string, number>>
  /** A grouped view's default-open groups, latched at its first data; null until then. */
  openByDefault: ReadonlySet<string> | null
}>

/** The paging for this render; `paging` itself when nothing changed, so a caller can store it while rendering. */
export function settleAgentListPaging(
  paging: AgentListPaging | null,
  keys: Readonly<{ resetKey: string; latchKey: string }>,
  sections: readonly AgentListSection[],
  grouped: boolean
): AgentListPaging {
  const current =
    paging?.resetKey === keys.resetKey
      ? paging
      : {
          ...keys,
          shown: {},
          groupsShown: GROUPS_PER_PAGE,
          workersShown: {},
          openByDefault: paging?.latchKey === keys.latchKey ? paging.openByDefault : null
        }
  return current.openByDefault === null &&
    grouped &&
    sections.some((section) => !isThreadPlaceSection(section))
    ? { ...current, openByDefault: defaultOpenGroups(sections) }
    : current
}

/** A header tap. Opening shows at least one page: a section or group the user opens is never cut to its preview. */
export function toggleAgentListSection(
  paging: AgentListPaging,
  entry: AgentListWindowSection
): AgentListPaging {
  const shown = Math.max(ownCount(paging.shown, entry.key, 0), AGENT_LIST_PAGE)
  return entry.open ? { ...paging } : { ...paging, shown: { ...paging.shown, [entry.key]: shown } }
}
