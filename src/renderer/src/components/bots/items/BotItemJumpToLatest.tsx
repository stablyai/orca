import { createContext, useContext } from 'react'
import { createPortal } from 'react-dom'
import { ArrowDownToLine } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'

export const BotItemToolbarContext = createContext<HTMLDivElement | null>(null)

/** Use the Back row, or the sticky status row in the Activity popover. Never cover a reply. */
export function BotItemJumpToLatest({ onJump }: { onJump: () => void }): React.JSX.Element {
  const toolbar = useContext(BotItemToolbarContext)
  const t = useTranslate()
  const label = t('components.native-chat.jumpToLatest', 'Jump to latest')
  const button = (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          aria-label={label}
          variant="ghost-muted"
          size={toolbar ? 'xs' : 'icon-xs'}
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => {
            const button = event.currentTarget
            if (document.activeElement === button) {
              button.closest<HTMLElement>('[data-bot-item-pane]')?.focus({ preventScroll: true })
            }
            onJump()
          }}
        >
          <ArrowDownToLine aria-hidden className="size-3.5" />
          {toolbar ? <span className="truncate @max-[280px]/item-pane:hidden">{label}</span> : null}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  )
  return toolbar ? createPortal(button, toolbar) : button
}
