import { LayoutGrid } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useChatSplitStore } from './chat-split-state'
import { openChatSplitWorkbench } from './chat-split-activation'

export function ChatSplitToolbarButton(): React.JSX.Element {
  const t = useTranslate()
  const enabled = useChatSplitStore((state) => state.snapshot.enabled)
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
          onClick={openChatSplitWorkbench}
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
