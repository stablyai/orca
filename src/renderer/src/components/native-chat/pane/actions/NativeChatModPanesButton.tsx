import { PanelRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useNativeChatModPanesContext } from '../../mod-panes/native-chat-mod-panes-context'

/** Shows or hides the chat's mod panes; absent while no mod draws one. */
export function NativeChatModPanesButton(): React.JSX.Element | null {
  const t = useTranslate()
  const modPanes = useNativeChatModPanesContext()
  if (!modPanes || modPanes.roster.panes.length === 0) {
    return null
  }
  const label = modPanes.hidden
    ? t('components.native-chat.modPanes.show', 'Show plugin panes')
    : t('components.native-chat.modPanes.hide', 'Hide plugin panes')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="pane-title"
          size="icon-xs"
          aria-label={label}
          aria-pressed={!modPanes.hidden}
          onClick={(event) => {
            event.stopPropagation()
            modPanes.setHidden(!modPanes.hidden)
          }}
        >
          <PanelRight className="size-3" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
