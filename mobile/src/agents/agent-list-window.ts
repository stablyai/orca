import type { AgentListGroupBy, AgentListSection } from './agent-list-model'
import { rowNeedsYou, type AgentListRow } from './agent-list-rows'

// The Agents tab's load order: how much of each section reaches the list before the user asks for more.
export const NEEDS_YOU_FIRST = 25
export const SECTION_FIRST = 10
export const GROUP_FIRST = 5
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
  /** Whether a disclosure was toggled away from its default. */
  toggled: (key: string) => boolean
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
  /** The disclosures a header tap flips: its own, and a choice left under the other default; none for search. */
  toggleKeys: readonly string[]
}>

export type AgentListWindow = Readonly<{
  sections: readonly AgentListWindowSection[]
  groupsRemaining: number
}>

/**
 * A header that starts open records its closing, one that starts closed its opening, under separate keys:
 * a group entering or leaving the latched three stays as the user left it instead of flipping.
 */
export function agentSectionDisclosureKey(
  groupBy: AgentListGroupBy,
  sectionKey: string,
  defaultOpen = false
): string {
  const closed = defaultOpen ? '-closed' : ''
  return sectionKey === 'idle'
    ? `agents:idle${closed}:${groupBy}`
    : `agents:section${closed}:${groupBy}:${sectionKey}`
}

export const agentWorkersDisclosureKey = (rowKey: string): string => `agents:workers:${rowKey}`

/** The groups a grouped view opens with; latched so live reordering moves none. */
function defaultOpenGroups(sections: readonly AgentListSection[]): ReadonlySet<string> {
  return new Set(sections.slice(0, GROUPS_OPEN_FIRST).map((section) => section.key))
}

function firstSlice(
  section: AgentListSection,
  grouped: boolean,
  openByDefault: ReadonlySet<string>
): { defaultOpen: boolean; first: number } {
  if (grouped) {
    // A group the user opens shows a full page; a default-open group only a preview.
    const latched = openByDefault.has(section.key)
    return { defaultOpen: latched, first: latched ? GROUP_FIRST : AGENT_LIST_PAGE }
  }
  // Failed, Working, Done and a last-seen computer start open with SECTION_FIRST rows.
  const first =
    section.kind === 'needs-you'
      ? NEEDS_YOU_FIRST
      : section.kind === 'search' || section.kind === 'idle'
        ? AGENT_LIST_PAGE
        : SECTION_FIRST
  return { defaultOpen: section.kind !== 'idle', first }
}

function windowSection(
  section: AgentListSection,
  state: AgentListWindowState,
  grouped: boolean
): AgentListWindowSection {
  const { defaultOpen, first } = firstSlice(section, grouped, state.openByDefault)
  // Search, and an offline computer's empty section, have nothing to fold.
  const foldable = section.kind !== 'search' && section.rows.length > 0
  const ownKey = agentSectionDisclosureKey(state.groupBy, section.key, defaultOpen)
  // Left set when the default changed under a choice; a tap clears it so the latest choice stands alone.
  const otherKey = agentSectionDisclosureKey(state.groupBy, section.key, !defaultOpen)
  const open = !foldable || defaultOpen !== state.toggled(ownKey)
  const total = section.rows.length
  const count = open ? Math.min(total, state.shown[section.key] ?? first) : 0
  const data: AgentListWindowItem[] = []
  for (const row of section.rows.slice(0, count)) {
    const workersOpen =
      row.workers.length > 0 ? state.toggled(agentWorkersDisclosureKey(row.key)) : undefined
    data.push({ kind: 'row', key: row.key, row, workersOpen })
    if (!workersOpen) {
      continue
    }
    const shownWorkers = state.workersShown[row.key] ?? AGENT_LIST_PAGE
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
    remaining: open ? total - count : 0,
    toggleKeys: !foldable ? [] : state.toggled(otherKey) ? [ownKey, otherKey] : [ownKey]
  }
}

/** What the list is handed: each section's first slice, never a row under a cut, a closed header or a closed coordinator. */
export function buildAgentListWindow(
  sections: readonly AgentListSection[],
  state: AgentListWindowState
): AgentListWindow {
  const grouped = state.groupBy !== 'status' && !state.searching
  const listed = grouped ? sections.slice(0, state.groupsShown) : sections
  return {
    sections: listed.map((section) => windowSection(section, state, grouped)),
    groupsRemaining: grouped ? Math.max(0, sections.length - listed.length) : 0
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
  return current.openByDefault === null && grouped && sections.length > 0
    ? { ...current, openByDefault: defaultOpenGroups(sections) }
    : current
}

/** A header tap. Opening shows at least one page: a section or group the user opens is never cut to its preview. */
export function toggleAgentListSection(
  paging: AgentListPaging,
  entry: AgentListWindowSection
): AgentListPaging {
  const shown = Math.max(paging.shown[entry.key] ?? 0, AGENT_LIST_PAGE)
  return entry.open ? { ...paging } : { ...paging, shown: { ...paging.shown, [entry.key]: shown } }
}
