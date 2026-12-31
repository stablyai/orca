// Keep mounted for fading; hidden state is inert and excluded from assistive technology.
// Icon-only glass circle: a translucent blurred panel fill and the composer's hairline keep it light over busy text.
// Over a worker pill or its open card it rides 8px above them (--native-chat-worker-jump-lift);
// in a pane too short for both it steps aside while the card is open.

import { ArrowDown, ChevronsDownUp } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { keepFocusOnPress, NATIVE_CHAT_FLOATING_BUTTON_CLASS } from './native-chat-floating-button'

export function NativeChatJumpToLatest({
  visible,
  onJump,
  onCollapseAll,
  label,
  beside
}: {
  visible: boolean
  onJump: () => void
  onCollapseAll?: () => void
  /** Jump to latest by default; names the button and its tooltip. */
  label?: string
  /** Another floating button sharing its row, before it. */
  beside?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const name = label ?? t('components.native-chat.jumpToLatest', 'Jump to latest')
  const collapseLabel = t('auto.components.PullRequestPage.dd94111c18', 'Collapse all')
  return (
    <div
      data-native-chat-jump-latest=""
      className="pointer-events-none absolute inset-x-0 bottom-[max(calc(var(--spacing)*3),var(--native-chat-worker-jump-lift,0px))] flex items-end justify-center gap-2 px-12 @max-lg:px-3"
    >
      {beside}
      {onCollapseAll && (
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label={collapseLabel}
              data-shown
              onMouseDown={keepFocusOnPress}
              onClick={onCollapseAll}
              className={cn(NATIVE_CHAT_FLOATING_BUTTON_CLASS, 'w-8 shrink-0')}
            >
              <ChevronsDownUp className="size-4" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {collapseLabel}
          </TooltipContent>
        </Tooltip>
      )}
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-label={name}
            data-shown={visible}
            inert={!visible}
            aria-hidden={!visible || undefined}
            onMouseDown={keepFocusOnPress}
            onClick={onJump}
            className={cn(NATIVE_CHAT_FLOATING_BUTTON_CLASS, 'w-8 shrink-0')}
          >
            <ArrowDown className="size-4" />
          </button>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {name}
        </TooltipContent>
      </Tooltip>
    </div>
  )
}
