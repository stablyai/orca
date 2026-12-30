import { useState, type KeyboardEvent } from 'react'
import { DropdownMenuItem, DropdownMenuLabel } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'

const COLUMNS = 7
const ROWS = 5
const CELLS = Array.from({ length: COLUMNS * ROWS }, (_, index) => ({
  column: (index % COLUMNS) + 1,
  row: Math.floor(index / COLUMNS) + 1
}))

// The cells are menu items in a grid, so arrows move by cell rather than down one list.
function moveInGrid(event: KeyboardEvent<HTMLDivElement>, index: number): void {
  const column = index % COLUMNS
  const steps: Record<string, number> = {
    ArrowRight: column === COLUMNS - 1 ? 0 : 1,
    // Left from the first column is the menu's own key: it closes the submenu.
    ArrowLeft: column === 0 ? 0 : -1,
    ArrowDown: COLUMNS,
    ArrowUp: -COLUMNS
  }
  const step = steps[event.key]
  if (!step) {
    return
  }
  event.preventDefault()
  const next = event.currentTarget.parentElement?.children[index + step]
  if (next instanceof HTMLElement) {
    next.focus()
  }
}

/** The size picker for a new table: columns by rows, the header being the first row. */
export function NativeChatMarkdownTableGrid({
  onPick
}: {
  onPick: (columns: number, rows: number) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [size, setSize] = useState({ column: 1, row: 1 })
  const label = (column: number, row: number): string =>
    t(
      'components.native-chat.markdownToolbar.insertTableSize',
      'Insert {{value0}}x{{value1}} table',
      {
        value0: column,
        value1: row
      }
    )

  return (
    <>
      <DropdownMenuLabel>{label(size.column, size.row)}</DropdownMenuLabel>
      <div className="grid grid-cols-7 gap-0.5 p-1">
        {CELLS.map(({ column, row }, index) => (
          <DropdownMenuItem
            key={`${column}x${row}`}
            aria-label={label(column, row)}
            onFocus={() => setSize({ column, row })}
            onKeyDown={(event) => moveInGrid(event, index)}
            onSelect={() => onPick(column, row)}
            variant="grid-cell"
            data-current={column <= size.column && row <= size.row}
          />
        ))}
      </div>
    </>
  )
}
