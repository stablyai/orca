import { useLayoutEffect, useRef, type RefObject } from 'react'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { MENU_SURFACE_CLASS } from '@/components/ui/menu-surface'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { AgentVariantIcon } from '@/components/agent/icons/AgentVariantIcon'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { markScrollEdges, revealAgent } from './agent-picker-rail-scroll'
import type { AgentModelJump, useAgentModelRail } from './use-agent-model-rail'

/** Slides out from behind the list with a button for each of its groups. */
export function AgentModelPickerRail({
  rail,
  rootRef,
  jumps,
  hasQuery,
  onJump,
  onClose
}: {
  rail: ReturnType<typeof useAgentModelRail>
  rootRef: RefObject<HTMLDivElement | null>
  jumps: readonly AgentModelJump[]
  hasQuery: boolean
  onJump: (jump: AgentModelJump) => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const buttons = useRef<HTMLDivElement>(null)
  const { out, active, side } = rail
  useLayoutEffect(() => {
    const marked = buttons.current?.querySelector<HTMLElement>('[aria-current="true"]')
    if (out && buttons.current && marked) {
      revealAgent(buttons.current, marked)
    }
  }, [out, active])
  return (
    <Popover open>
      <PopoverAnchor virtualRef={rootRef} />
      <PopoverContent
        tone="bare"
        side={side}
        align="start"
        sideOffset={5}
        alignOffset={-1}
        avoidCollisions={false}
        inert={!out}
        // Under the menu, whose edge it slides out from.
        className="z-[65]"
        aria-label={t('agentPicker.jumpTo', 'Jump to')}
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        // It is part of the menu, whose first Escape clears the search.
        onEscapeKeyDown={(event) => {
          event.preventDefault()
          if (!hasQuery) {
            onClose()
          }
        }}
      >
        <div
          data-agent-model-rail=""
          className={cn(
            MENU_SURFACE_CLASS,
            'overflow-hidden p-0 transition-[translate,opacity] motion-reduce:transition-none',
            out
              ? 'pointer-events-auto translate-x-0 opacity-100 duration-240 ease-[cubic-bezier(0.22,1,0.36,1)]'
              : cn(
                  'pointer-events-none opacity-0 duration-160 ease-in',
                  side === 'left' ? 'translate-x-8' : '-translate-x-8'
                )
          )}
          // Focus, and typing, stay in the search field.
          onMouseDown={(event) => event.preventDefault()}
          onPointerEnter={rail.hold}
          onPointerLeave={rail.letGo}
        >
          <div
            ref={buttons}
            // oxlint-disable-next-line renderer-scrollbar-style/require-styled-vertical-scrollbar -- rail uses edge fades instead of visible scrollbars
            className="relative flex max-h-[min(28rem,var(--radix-popover-content-available-height))] flex-col gap-0.5 overflow-x-hidden overflow-y-auto p-1 scrollbar-none data-[scroll-fade=both]:[mask-image:linear-gradient(to_bottom,transparent,#000_20px,#000_calc(100%-20px),transparent)] data-[scroll-fade=bottom]:[mask-image:linear-gradient(to_bottom,#000_calc(100%-20px),transparent)] data-[scroll-fade=top]:[mask-image:linear-gradient(to_bottom,transparent,#000_20px)]"
            onScroll={(event) => markScrollEdges(event.currentTarget)}
          >
            {jumps.map((jump) => (
              <Tooltip key={jump.key}>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    // A pointer shortcut: arrows and search already reach every row.
                    tabIndex={-1}
                    aria-label={jump.label}
                    aria-current={jump.key === active || undefined}
                    className="grid size-7 shrink-0 cursor-pointer place-items-center rounded-md opacity-65 outline-none transition-[background-color,opacity] hover:opacity-100 aria-[current=true]:bg-foreground/12 aria-[current=true]:opacity-100 forced-colors:aria-[current=true]:outline-2 forced-colors:aria-[current=true]:-outline-offset-2 forced-colors:aria-[current=true]:outline-[Highlight] forced-colors:aria-[current=true]:outline-solid"
                    onClick={() => onJump(jump)}
                  >
                    {typeof jump.icon === 'string' ? (
                      <AgentVariantIcon agent={jump.icon} size={16} className="size-4 shrink-0" />
                    ) : (
                      jump.icon
                    )}
                  </button>
                </TooltipTrigger>
                <TooltipContent side={side} sideOffset={6}>
                  {jump.label}
                </TooltipContent>
              </Tooltip>
            ))}
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}
