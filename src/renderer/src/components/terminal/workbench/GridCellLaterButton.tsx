import React from 'react'
import { Flag } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { toggleWorkspaceLater } from '@/lib/workspace/grid-view/grid-view-core-store'
import { withShortcutHint } from '@/lib/keyboard/with-shortcut-hint'

/** The cell header's "come back later" flag: filled while the cell is tagged. */
export function GridCellLaterButton({
  workspaceId,
  later,
  shortcut
}: {
  workspaceId: string
  later: boolean
  shortcut: string | null
}): React.JSX.Element {
  const t = useTranslate()
  const label = later
    ? t('gridView.cell.laterClear', 'Clear the come-back-later tag')
    : t(
        'gridView.cell.laterSet',
        'Come back to this later: the cell stays yellow until you run something or message an agent here'
      )
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      aria-label={label}
      aria-pressed={later}
      title={withShortcutHint(label, shortcut)}
      // Tagging must not make the cell active first.
      onPointerDown={(event) => event.stopPropagation()}
      onClick={() => toggleWorkspaceLater(workspaceId)}
      data-grid-view-cell-later={later ? 'true' : 'false'}
    >
      <Flag className={cn(later && 'fill-grid-view-later text-grid-view-later')} />
    </Button>
  )
}
