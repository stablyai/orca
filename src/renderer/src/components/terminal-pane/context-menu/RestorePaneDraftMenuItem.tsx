import { Copy, RotateCcw } from 'lucide-react'
import { toast } from 'sonner'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { previousPaneDraftAction } from '@/store/native-chat/drafts/native-chat-composer-draft-move'

export function RestorePaneDraftMenuItem({
  paneKey
}: {
  paneKey: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const action = previousPaneDraftAction(paneKey)
  if (!action) {
    return null
  }
  const changed = () =>
    toast.info(
      t(
        'components.terminalPane.draftChanged',
        'The pane or draft changed. Reopen the menu to try again.'
      )
    )
  if (action.kind === 'copy') {
    const copy = async () => {
      const text = action.read()
      if (!text) {
        changed()
        return
      }
      try {
        await window.api.ui.writeTerminalClipboardText(text)
        toast.success(
          t('components.terminalPane.draftCopied', 'Copied draft text and any file references')
        )
      } catch {
        toast.error(t('components.terminalPane.draftCopyFailed', "Couldn't copy the draft"))
      }
    }
    return (
      <DropdownMenuItem onSelect={() => void copy()}>
        <Copy />
        {t('components.terminalPane.copyPreviousDraft', 'Copy Previous Chat Draft')}
      </DropdownMenuItem>
    )
  }
  const onSelect = () => {
    if (action.restore()) {
      toast.success(t('components.terminalPane.draftRestored', 'Unsent draft restored in chat'))
    } else {
      changed()
    }
  }
  return (
    <DropdownMenuItem onSelect={onSelect}>
      <RotateCcw />
      {t('components.terminalPane.restoreDraft', 'Restore Previous Chat Draft')}
    </DropdownMenuItem>
  )
}
