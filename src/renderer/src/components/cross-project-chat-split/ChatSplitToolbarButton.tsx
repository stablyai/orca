import { LayoutGrid } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { navigateFromRail } from '@/components/app-rail/app-rail-navigation'
import { useChatSplitStore } from './chat-split-state'
import { closeChatSplitWorkbench, openChatSplitWorkbench } from './chat-split-activation'

export function ChatSplitToolbarButton(): React.JSX.Element {
  const t = useTranslate()
  const splitEnabled = useChatSplitStore((state) => state.snapshot.enabled)
  const terminalView = useAppStore((state) => state.activeView === 'terminal')
  const enabled = splitEnabled && terminalView
  const label = t('chatSplit.open', 'Multi-project workbench')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant={enabled ? 'secondary' : 'ghost'}
          size="icon-xs"
          className="text-muted-foreground"
          aria-label={label}
          aria-pressed={enabled}
          onClick={() =>
            navigateFromRail(enabled ? closeChatSplitWorkbench : openChatSplitWorkbench)
          }
        >
          <LayoutGrid className="size-3.5" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
