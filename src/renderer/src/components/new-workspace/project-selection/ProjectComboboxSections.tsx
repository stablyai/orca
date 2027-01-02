import type { ReactNode } from 'react'
import { PinnedProjectRows, ProjectPinChip, SortablePinnedRow } from './ProjectComboboxPins'
import { ProjectOptionRow, ProjectRowTrailing } from './ProjectComboboxRow'
import type { ProjectOptionSection, ScoredProjectOption } from './project-combobox-matching'

export function ProjectComboboxSections({
  sections,
  value,
  armedKey,
  listId,
  pinnedIds,
  ambiguous,
  shortcut,
  onArm,
  onCommit,
  onTogglePin,
  onMovePin
}: {
  sections: readonly ProjectOptionSection[]
  value: string | null
  armedKey: string | null
  listId: string
  pinnedIds: readonly string[]
  ambiguous: ReadonlySet<string>
  shortcut?: (id: string) => ReactNode
  onArm: (id: string) => void
  onCommit: (id: string) => void
  onTogglePin: (id: string) => void
  onMovePin: (id: string, overId: string) => void
}): React.JSX.Element {
  const shortcutSizer = sections
    .flatMap((section) => section.items)
    .map(({ option }) => shortcut?.(option.id))
    .find(Boolean)
  const renderRow = ({ option, nameHits, detailHits }: ScoredProjectOption) => {
    const { id } = option
    const armed = armedKey === id
    const pin = (
      <ProjectPinChip
        pinned={pinnedIds.includes(id)}
        armed={armed}
        shortcut={shortcut?.(id)}
        shortcutSizer={shortcutSizer}
        onToggle={() => onTogglePin(id)}
      />
    )
    return (
      <ProjectOptionRow
        key={id}
        option={option}
        nameHits={nameHits}
        detailHits={detailHits}
        armed={armed}
        current={id === value}
        trailing={
          shortcut ? <ProjectRowTrailing current={id === value}>{pin}</ProjectRowTrailing> : pin
        }
        ambiguous={ambiguous.has(id)}
        optionId={armed ? `${listId}-armed` : undefined}
        onArm={() => onArm(id)}
        onCommit={() => onCommit(id)}
      />
    )
  }

  return (
    <>
      {sections.map((section) => (
        // Group role preserves accessible ownership and makes section headings announceable.
        <div key={section.key} role="group" aria-label={section.heading ?? undefined}>
          {section.heading ? (
            <div
              aria-hidden="true"
              className="px-2.5 pt-2 pb-1 text-[11px] font-semibold tracking-[0.05em] text-muted-foreground uppercase"
            >
              {section.heading}
            </div>
          ) : null}
          {section.key === 'pinned' ? (
            <PinnedProjectRows
              ids={section.items.map(({ option }) => option.id)}
              onMove={onMovePin}
            >
              {section.items.map((scored) => (
                <SortablePinnedRow key={scored.option.id} id={scored.option.id}>
                  {renderRow(scored)}
                </SortablePinnedRow>
              ))}
            </PinnedProjectRows>
          ) : (
            section.items.map(renderRow)
          )}
        </div>
      ))}
    </>
  )
}
