import type { MouseEvent } from 'react'
import { Settings2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'

/** Opens agent settings over the form. */
export function AgentSettingsButton({
  onOpen
}: {
  onOpen: (invoker: HTMLButtonElement) => void
}): React.JSX.Element {
  const t = useTranslate()
  const label = t('auto.components.NewWorkspaceComposerCard.ab63f25397', 'Open agent settings')
  const openSettings = (event: MouseEvent<HTMLButtonElement>): void => onOpen(event.currentTarget)
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          onClick={openSettings}
          tabIndex={-1}
          className="size-5 shrink-0 rounded-sm text-muted-foreground hover:text-foreground"
          aria-label={label}
        >
          <Settings2 className="size-3" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={6}>
        {t('auto.components.NewWorkspaceComposerCard.ba64270bdb', 'Configure agents')}
      </TooltipContent>
    </Tooltip>
  )
}
