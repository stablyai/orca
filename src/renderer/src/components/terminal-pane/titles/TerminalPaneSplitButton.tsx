import { SquareSplitHorizontal, SquareSplitVertical } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { PaneTitleOverlayRect } from './pane-title-overlay-rects'

export function TerminalPaneSplitButton({
  side,
  isActivePane,
  onSplit
}: {
  side: PaneTitleOverlayRect['splitSide']
  isActivePane: boolean
  onSplit: (direction: 'vertical' | 'horizontal') => void
}): React.JSX.Element {
  const t = useTranslate()
  const splitRight = side === 'right'
  const SplitIcon = splitRight ? SquareSplitHorizontal : SquareSplitVertical
  const splitLabel = splitRight
    ? t('auto.components.terminal.pane.TerminalContextMenu.20e565d865', 'Split Terminal Right')
    : t('auto.components.terminal.pane.TerminalContextMenu.98bccf4fa2', 'Split Terminal Down')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="pane-title"
          size="icon-xs"
          data-contextual-tour-target={isActivePane ? 'terminal-pane-split-target' : undefined}
          aria-label={splitLabel}
          onClick={(event) => {
            event.stopPropagation()
            onSplit(splitRight ? 'vertical' : 'horizontal')
          }}
        >
          <SplitIcon className="size-3" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={4}>
        {splitLabel}
      </TooltipContent>
    </Tooltip>
  )
}
