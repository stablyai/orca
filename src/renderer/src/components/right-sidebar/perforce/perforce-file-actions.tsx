import { Plus, Undo2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { PerforceEntry } from '../../../../../shared/perforce/perforce-types'
import { useTranslate } from '@/i18n/use-translate'

/** Hover actions on a file row: open (add or edit) and revert. */
export function PerforceFileActions({
  entry,
  busy,
  onOpen,
  onDiscard
}: {
  entry: PerforceEntry
  busy: boolean
  onOpen: () => void
  onDiscard: () => void
}) {
  const t = useTranslate()
  return (
    <>
      {entry.group === 'opened' ? null : (
        <Button
          variant="ghost"
          size="icon-xs"
          title={
            entry.group === 'new'
              ? t('perforce.ui.markForAdd', 'Mark for add')
              : t('perforce.ui.openForEdit', 'Open for edit')
          }
          disabled={busy}
          onClick={onOpen}
        >
          <Plus />
        </Button>
      )}
      <Button
        variant="ghost"
        size="icon-xs"
        title={t('perforce.ui.revertChanges', 'Revert changes')}
        disabled={busy}
        onClick={onDiscard}
      >
        <Undo2 />
      </Button>
    </>
  )
}
