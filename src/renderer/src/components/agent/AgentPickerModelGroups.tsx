import type { ReactNode } from 'react'
import { CommandGroup } from '@/components/ui/command'
import type { AgentSessionModelGroup } from '../../../../shared/agent-session/options/model-catalog/agent-session-model-option'

export function AgentPickerModelGroups<T extends { group?: AgentSessionModelGroup }>({
  rows,
  renderRow
}: {
  rows: readonly T[]
  renderRow: (row: T) => ReactNode
}): React.JSX.Element {
  const sections = new Map<string | undefined, { label?: string; rows: T[] }>()
  for (const row of rows) {
    const id = row.group?.id
    const section = sections.get(id)
    if (section) {
      section.rows.push(row)
    } else {
      sections.set(id, { label: row.group?.label, rows: [row] })
    }
  }
  return (
    <>
      {[...sections].map(([id, section]) => (
        <CommandGroup
          key={id === undefined ? 'ungrouped' : `group:${id}`}
          value={id === undefined ? 'ungrouped' : `group:${id}`}
          heading={section.label}
        >
          {section.rows.map(renderRow)}
        </CommandGroup>
      ))}
    </>
  )
}
