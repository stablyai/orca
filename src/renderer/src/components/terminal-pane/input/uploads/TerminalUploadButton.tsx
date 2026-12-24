import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { openTerminalUploads } from './terminal-uploads'
import { Paperclip } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'

export function TerminalUploadButton({
  worktreeId
}: {
  worktreeId: string
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!isPairedWebClientWindow()) {
    return null
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="pane-title"
          size="icon-xs"
          aria-label={t('terminalUploads.title', 'Temporary files')}
          onClick={(event) => {
            event.stopPropagation()
            openTerminalUploads(worktreeId)
          }}
        >
          <Paperclip className="size-3" />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{t('terminalUploads.title', 'Temporary files')}</TooltipContent>
    </Tooltip>
  )
}
