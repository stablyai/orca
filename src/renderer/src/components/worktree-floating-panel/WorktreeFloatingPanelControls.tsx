import { Minus, PictureInPicture, type LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'

function PanelControlButton({
  label,
  Icon,
  onClick,
  disabled = false
}: {
  label: string
  Icon: LucideIcon
  onClick: () => void
  disabled?: boolean
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="icon-xs"
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
        >
          <Icon className="size-3.5" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

/** Moves the panel's visible tab into the workspace layout, or hides the panel. */
export function WorktreeFloatingPanelControls({
  canMoveToSplit,
  onMoveToSplit,
  onMinimize
}: {
  canMoveToSplit: boolean
  onMoveToSplit: () => void
  onMinimize: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex items-center gap-1 px-2" data-floating-terminal-no-drag>
      <PanelControlButton
        label={t(
          'auto.components.tab.bar.TabWorkspaceLayoutMenuSection.moveToPaneColumn',
          'Move Tab to Split'
        )}
        Icon={PictureInPicture}
        disabled={!canMoveToSplit}
        onClick={onMoveToSplit}
      />
      <PanelControlButton
        label={t(
          'auto.components.floating.terminal.FloatingTerminalWindowControls.2f6054342c',
          'Minimize'
        )}
        Icon={Minus}
        onClick={onMinimize}
      />
    </div>
  )
}
