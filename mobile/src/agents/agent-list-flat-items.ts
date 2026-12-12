import type { AgentListSection } from './agent-list-model'
import type { AgentListRow } from './agent-list-rows'

export const agentWorkersDisclosureKey = (row: Pick<AgentListRow, 'key'>): string =>
  `agents:workers:${row.key}`

export const agentIdleDisclosureKey = (idleKey = ''): string => `agents:idle:${idleKey}`

type GroupBounds = Readonly<{ firstInGroup: boolean; lastInGroup: boolean; showSeparator: boolean }>

export type AgentListFlatItem =
  | Readonly<{ kind: 'heading'; key: string; section: AgentListSection; first: boolean }>
  | (GroupBounds &
      Readonly<{
        kind: 'row'
        key: string
        row: AgentListRow
        footer: AgentListSection['footer']
        nameDesktop: boolean
        workersOpen?: boolean
      }>)
  | (GroupBounds &
      Readonly<{ kind: 'idle-fold'; key: string; idleKey: string; count: number; open: boolean }>)

type GroupEntry =
  | {
      kind: 'row'
      key: string
      row: AgentListRow
      footer: AgentListSection['footer']
      nameDesktop: boolean
      workersOpen?: boolean
    }
  | { kind: 'idle-fold'; key: string; idleKey: string; count: number; open: boolean }

/** Flattens grouped agent sections into one virtualizable list while keeping each section's card bounds. */
export function flattenAgentListItems(
  sections: readonly AgentListSection[],
  idleKeySuffix: string,
  isOpen: (key: string) => boolean
): AgentListFlatItem[] {
  const items: AgentListFlatItem[] = []
  const idleKey = agentIdleDisclosureKey(idleKeySuffix)
  const expandRows = (section: AgentListSection, rows: readonly AgentListRow[], prefix: string) =>
    rows.flatMap((row): GroupEntry[] => {
      const key = `${section.key}:${prefix}${row.key}`
      const workersOpen =
        row.workers.length > 0 ? isOpen(agentWorkersDisclosureKey(row)) : undefined
      const base = { footer: section.footer, nameDesktop: section.nameDesktop }
      return [
        { kind: 'row', key, row, ...base, workersOpen },
        ...(workersOpen
          ? row.workers.map((worker): GroupEntry => ({
              kind: 'row',
              key: `${key}>${worker.key}`,
              row: worker,
              ...base
            }))
          : [])
      ]
    })

  sections.forEach((section, sectionIndex) => {
    items.push({
      kind: 'heading',
      key: `heading:${section.key}`,
      section,
      first: sectionIndex === 0
    })
    const groupEntries = section.kind === 'idle' ? [] : expandRows(section, section.rows, '')
    const idleRows = section.kind === 'idle' ? section.rows : []
    if (idleRows.length > 0) {
      const open = isOpen(idleKey)
      groupEntries.push({
        kind: 'idle-fold',
        key: `idle-fold:${section.key}`,
        idleKey,
        count: idleRows.length,
        open
      })
      if (open) {
        groupEntries.push(...expandRows(section, idleRows, 'idle>'))
      }
    }
    const lastIndex = groupEntries.length - 1
    groupEntries.forEach((entry, index) => {
      items.push({
        ...entry,
        firstInGroup: index === 0,
        lastInGroup: index === lastIndex,
        showSeparator: index > 0
      })
    })
  })
  return items
}
