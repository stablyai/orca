import { RotateCcw } from 'lucide-react'
import { toast } from 'sonner'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { restorePreviousPaneDraft } from '../../native-chat/drafts/native-chat-composer-draft-move'

export function RestorePaneDraftMenuItem({
  paneKey
}: {
  paneKey: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const restore = restorePreviousPaneDraft(paneKey)
  if (!restore) {
    return null
  }
  const onSelect = () => {
    if (restore()) {
      toast.success(t('components.terminalPane.draftRestored', 'Unsent draft restored in chat'))
    } else {
      toast.info(
        t(
          'components.terminalPane.draftChanged',
          'The pane or draft changed. Reopen the menu to try again.'
        )
      )
    }
  }
  return (
    <DropdownMenuItem onSelect={onSelect}>
      <RotateCcw />
      {t('components.terminalPane.restoreDraft', 'Restore Previous Chat Draft')}
    </DropdownMenuItem>
  )
}
