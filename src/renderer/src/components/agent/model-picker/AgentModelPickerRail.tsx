import { memo, useLayoutEffect, useState, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { MENU_SURFACE_CLASS } from '@/components/ui/menu-surface'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { AgentVariantIcon } from '@/components/agent/icons/AgentVariantIcon'
import { useTranslate } from '@/i18n/use-translate'
import { shallow } from '@/store/shallow'
import { cn } from '@/lib/class-names'
import { markScrollEdges, revealAgent } from '../launch-picker/agent-picker-rail-scroll'
import { AgentModelPickerBotsIcon } from './AgentModelPickerBotsIcon'
import { useAgentModelRail, type AgentModelJump } from '../use-agent-model-rail'

type AgentModelPickerRailProps = {
  listRef: RefObject<HTMLDivElement | null>
  rootRef: RefObject<HTMLDivElement | null>
  jumps: readonly AgentModelJump[]
  /** Where the setup card landed, which the rail stays clear of. */
  cardSide: 'left' | 'right'
  hasQuery: boolean
  onJump: (jump: AgentModelJump) => string | undefined
  onClose: () => void
}

const sameJump = (a: AgentModelJump, b: AgentModelJump | undefined): boolean =>
  a.key === b?.key &&
  a.label === b.label &&
  (typeof a.icon === 'string' || typeof b.icon === 'string'
    ? a.icon === b.icon
    : shallow(a.icon, b.icon))

/** Slides out from behind the list with a button for each of its groups. */
function Rail({
  listRef,
  rootRef,
  jumps,
  cardSide,
  hasQuery,
  onJump,
  onClose
}: AgentModelPickerRailProps): React.JSX.Element | null {
  const t = useTranslate()
  // Its popover mounts it a commit late, so revealing the mark waits for the element itself.
  const [strip, setStrip] = useState<HTMLDivElement | null>(null)
  const side = cardSide === 'left' ? 'right' : 'left'
  const rail = useAgentModelRail({ list: listRef, root: rootRef, jumps, side })
  const { out, active } = rail
  useLayoutEffect(() => {
    if (!out || !strip) {
      return
    }
    // Its height follows the menu's, which is known only once both are placed.
    const resized = new ResizeObserver(() => {
      const marked = strip.querySelector<HTMLElement>('[aria-current="true"]')
      if (marked) {
        revealAgent(strip, marked)
      }
    })
    resized.observe(strip)
    return () => resized.disconnect()
  }, [strip, out, active])
  if (!rail.used || jumps.length < 2) {
    return null
  }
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
            // At most as tall as the menu, whose 1px borders lie outside the anchor.
            'flex max-h-[calc(var(--radix-popover-trigger-height)_+_2px)] flex-col overflow-hidden p-0 transition-[translate,opacity] motion-reduce:transition-none',
            out
              ? 'pointer-events-auto translate-x-0 opacity-100 duration-240 ease-[cubic-bezier(0.22,1,0.36,1)]'
              : cn(
                  'pointer-events-none opacity-0 duration-160 ease-in',
                  side === 'left' ? 'translate-x-8' : '-translate-x-8'
                ),
            side === 'left' ? 'starting:translate-x-8' : 'starting:-translate-x-8',
            'starting:opacity-0'
          )}
          // Focus, and typing, stay in the search field.
          onMouseDown={(event) => event.preventDefault()}
          onPointerEnter={rail.hold}
          onPointerLeave={rail.letGo}
        >
          <div
            ref={setStrip}
            // oxlint-disable-next-line renderer-scrollbar-style/require-styled-vertical-scrollbar -- rail uses edge fades instead of visible scrollbars
            className="relative flex min-h-0 flex-col gap-0.5 overflow-x-hidden overflow-y-auto p-[5px] scrollbar-none data-[scroll-fade=both]:[mask-image:linear-gradient(to_bottom,transparent,#000_20px,#000_calc(100%-20px),transparent)] data-[scroll-fade=bottom]:[mask-image:linear-gradient(to_bottom,#000_calc(100%-20px),transparent)] data-[scroll-fade=top]:[mask-image:linear-gradient(to_bottom,transparent,#000_20px)]"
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
                    className="grid size-[30px] shrink-0 cursor-pointer place-items-center rounded-md opacity-65 outline-none transition-[background-color,opacity] hover:opacity-100 aria-[current=true]:bg-foreground/12 aria-[current=true]:opacity-100 forced-colors:aria-[current=true]:outline-2 forced-colors:aria-[current=true]:-outline-offset-2 forced-colors:aria-[current=true]:outline-[Highlight] forced-colors:aria-[current=true]:outline-solid"
                    onClick={() => {
                      // Expanding an agent changes the row positions measured by the rail.
                      const highlighted = flushSync(() => onJump(jump))
                      rail.jump(jump, highlighted)
                    }}
                  >
                    {typeof jump.icon === 'string' ? (
                      <AgentVariantIcon agent={jump.icon} size={16} className="size-4 shrink-0" />
                    ) : (
                      <AgentModelPickerBotsIcon bots={jump.icon} />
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

/** The picker redraws whenever another row lights, which changes nothing here. */
export const AgentModelPickerRail = memo(
  Rail,
  ({ jumps, ...a }, { jumps: next, ...b }) =>
    shallow(a, b) &&
    jumps.length === next.length &&
    jumps.every((jump, index) => sameJump(jump, next[index]))
)
