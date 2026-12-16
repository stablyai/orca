// Keep mounted for fading; hidden state is inert and excluded from assistive technology.
// Icon-only glass circle: a translucent blurred panel fill and the composer's hairline keep it light over busy text.
// Over a worker pill or its open card it rides 8px above them (--native-chat-worker-jump-lift);
// in a pane too short for both it steps aside while the card is open.

import { createPortal } from 'react-dom'
import { Button } from '@/components/ui/button'
import { useNativeChatJumpTarget } from './NativeChatJumpTarget'
import { ArrowDown, ArrowDownToLine } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'

/** Keeps focus where the reader was typing: a pointer press never moves it here. */
function keepFocus(event: React.MouseEvent): void {
  event.preventDefault()
}

export function NativeChatJumpToLatest({
  visible,
  onJump,
  label
}: {
  visible: boolean
  onJump: () => void
  /** Jump to latest by default; names the button and its tooltip. */
  label?: string
}): React.JSX.Element {
  const t = useTranslate()
  const name = label ?? t('components.native-chat.jumpToLatest', 'Jump to latest')
  const target = useNativeChatJumpTarget()
  const attributes = {
    type: 'button',
    'aria-label': name,
    'data-shown': visible,
    'data-native-chat-jump-latest': '',
    inert: !visible,
    'aria-hidden': !visible || undefined,
    onMouseDown: keepFocus,
    onClick: onJump
  } as const
  const jump = (
    <Tooltip>
      <TooltipTrigger asChild>
        {target ? (
          <Button {...attributes} variant="outline" size="icon-round-compact" className="size-7">
            <ArrowDownToLine aria-hidden className="size-3.5" />
          </Button>
        ) : (
          <button
            {...attributes}
            className="absolute bottom-[max(calc(var(--spacing)*3),var(--native-chat-worker-jump-lift,0px))] left-1/2 flex size-8 -translate-x-1/2 items-center justify-center rounded-full border border-chat-composer-border bg-popover/80 text-popover-foreground shadow-sm data-[shown=true]:backdrop-blur-md motion-safe:[transition:opacity_150ms_var(--ease-out),translate_150ms_var(--ease-out),background-color_150ms_var(--ease-out),backdrop-filter_150ms_step-end] motion-safe:data-[shown=true]:[transition:opacity_150ms_var(--ease-out),translate_150ms_var(--ease-out),background-color_150ms_var(--ease-out),backdrop-filter_0ms] hover:bg-popover/95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:border-white/18 dark:bg-secondary/95 dark:hover:bg-accent [[data-worker-dock-cramped]_&]:invisible data-[shown=false]:pointer-events-none data-[shown=false]:translate-y-1 data-[shown=false]:opacity-0"
          >
            <ArrowDown className="size-4" />
          </button>
        )}
      </TooltipTrigger>
      <TooltipContent side={target ? 'bottom' : 'top'} sideOffset={4}>
        {name}
      </TooltipContent>
    </Tooltip>
  )
  return target
    ? createPortal(
        <span
          data-shown={visible}
          className="flex motion-safe:transition-opacity data-[shown=false]:pointer-events-none data-[shown=false]:opacity-0"
        >
          {jump}
        </span>,
        target
      )
    : jump
}
