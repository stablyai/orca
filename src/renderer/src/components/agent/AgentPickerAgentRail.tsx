import { useState, type ComponentProps, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Check, SquareTerminal } from 'lucide-react'
import { AgentVariantIcon } from '@/components/agent/icons/AgentVariantIcon'
import { Command, CommandGroup, CommandItem, CommandList } from '@/components/ui/command'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { AgentDefaultContextMenu } from './agent-combobox-items'
import type { AgentPickerChoice } from './agent-picker-search-rows'
import type { AgentPickerEntry } from '../../../../shared/agent-launch/picker/agent-launch-picker'

type Agent = AgentPickerEntry['agent']

// The Blank Terminal pane has no search; its list takes focus instead. False when the pane has neither.
const focusSearch = (from: Element) => {
  const target = from
    .closest('[data-agent-launch-picker]')
    ?.querySelector<HTMLElement>('[cmdk-input]:not(:disabled), [data-agent-picker-blank-terminal]')
  target?.focus({ preventScroll: true })
  return Boolean(target)
}

// Fades whichever rail edge has more agents past it, so an overflowing rail shows it scrolls.
const markScrollEdges = (rail: HTMLElement) => {
  const above = rail.scrollTop > 1
  const below = rail.scrollTop + rail.clientHeight < rail.scrollHeight - 1
  const fade = above && below ? 'both' : above ? 'top' : below ? 'bottom' : ''
  if (rail.dataset.scrollFade !== fade) {
    rail.dataset.scrollFade = fade
  }
}

/** The rail's edge fade, in px; a revealed agent clears it so its marker and focus ring stay whole. */
const RAIL_FADE = 20

const revealAgent = (rail: HTMLElement, target: HTMLElement) => {
  const top = target.offsetTop - RAIL_FADE
  const bottom = target.offsetTop + target.offsetHeight + RAIL_FADE
  if (bottom > rail.scrollTop + rail.clientHeight) {
    rail.scrollTop = bottom - rail.clientHeight
  } else if (top < rail.scrollTop) {
    rail.scrollTop = top
  }
  markScrollEdges(rail)
}

// The browsed agent stays in view as the menu settles its height; the user's own scrolling is left alone.
const bindAgentRailScroll = (rail: HTMLElement | null) => {
  if (!rail) {
    return
  }
  const reveal = () => {
    // A keyboard-focused agent wins over the browsed one, so a resize never hides focus.
    const target =
      rail.querySelector<HTMLElement>('[role="tab"]:focus') ??
      rail.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
    if (target) {
      revealAgent(rail, target)
    } else {
      markScrollEdges(rail)
    }
  }
  const onScroll = () => markScrollEdges(rail)
  rail.addEventListener('scroll', onScroll, { passive: true })
  const resized = new ResizeObserver(reveal)
  resized.observe(rail)
  // Agents added or removed while the menu is open change what lies past each edge.
  const rows = new MutationObserver(onScroll)
  rows.observe(rail, { childList: true })
  return () => {
    resized.disconnect()
    rows.disconnect()
    rail.removeEventListener('scroll', onScroll)
  }
}

const focusOnMount = (node: HTMLElement | null) => node?.focus({ preventScroll: true })

/** Rail rows and padding, in px; the pane beside it is at least as tall as the main-era list. */
const RAIL_ROW_HEIGHT = 30
const RAIL_PADDING = 8
const RAIL_DIVIDER_HEIGHT = 9
const PANE_MIN_HEIGHT = '16.25rem'

export type AgentPickerAgentRailProps = {
  entries: AgentPickerEntry[]
  /** Null while the Blank Terminal tile is the selected agent. */
  pane: Agent | null
  blankTerminal?: AgentPickerChoice
  defaultAgent?: Agent | 'blank' | null
  onSetDefault?: (agent: Agent) => void
  onSelect: (agent: Agent) => void
  /** ArrowUp from the first agent, or Shift+Tab: the rows over the rail. */
  onLeaveUp?: () => void
}

/**
 * Where a pane puts its search and models: beside the rail. The rail stays mounted while keyed
 * panes swap, so its focus and scroll survive a change of agent.
 */
export function useAgentPickerRailPane() {
  const [slot, setSlot] = useState<HTMLElement | null>(null)
  return {
    paneRef: setSlot,
    frame: (pane: ReactNode) => (slot ? createPortal(pane, slot) : null)
  }
}

/** The picker's capture handler: Shift+Tab from the pane's search goes back to the browsed agent. */
export function returnToAgentRail(event: KeyboardEvent<HTMLElement>) {
  if (
    event.key === 'Tab' &&
    event.shiftKey &&
    event.target instanceof HTMLElement &&
    event.target.matches('[cmdk-input], [data-agent-picker-blank-terminal]')
  ) {
    event.preventDefault()
    event.stopPropagation()
    const selected = event.currentTarget.querySelector<HTMLElement>(
      '[role="tab"][aria-selected="true"]'
    )
    selected?.focus()
    const rail = selected?.closest<HTMLElement>('[role="tablist"]')
    if (selected && rail) {
      revealAgent(rail, selected)
    }
  }
}

/** Agents in a left rail beside their pane (search and models); picking one only browses it. */
export function AgentPickerAgentRail({
  paneRef,
  ...rail
}: AgentPickerAgentRailProps & { paneRef: (node: HTMLElement | null) => void }) {
  const rows = rail.entries.length + (rail.blankTerminal ? 1 : 0)
  const railHeight =
    rows * RAIL_ROW_HEIGHT + RAIL_PADDING + (rail.blankTerminal ? RAIL_DIVIDER_HEIGHT : 0)
  return (
    <div
      // Why a set height: the rail sets it, so a long model list scrolls instead of growing
      // the menu; in a height-capped menu the row shrinks and both columns scroll.
      className="flex min-h-28 shrink"
      style={{ height: `max(${PANE_MIN_HEIGHT}, ${railHeight}px)` }}
    >
      <AgentPickerAgentList {...rail} />
      <div className="relative min-w-0 flex-1 border-l border-border">
        {/* Why: the model list fills the rail's height; at the smallest height the pane scrolls whole. */}
        <div
          ref={paneRef}
          // The setup panel's surface marker, so portaled model rows keep its flat highlight.
          data-agent-launch-setup=""
          className="absolute inset-0 flex flex-col [&_[cmdk-list]]:h-auto [&_[cmdk-list]]:max-h-none [&_[cmdk-list]]:min-h-0! [&_[cmdk-list]]:flex-1 [&>[cmdk-root]]:overflow-y-auto [&>[cmdk-root]]:scrollbar-sleek"
        />
      </div>
    </div>
  )
}

function AgentPickerAgentList({
  entries,
  pane,
  blankTerminal,
  defaultAgent,
  onSetDefault,
  onSelect,
  onLeaveUp
}: AgentPickerAgentRailProps) {
  const t = useTranslate()
  return (
    <div
      ref={bindAgentRailScroll}
      role="tablist"
      aria-orientation="vertical"
      aria-label={t('agentPicker.agents', 'Agents')}
      className="relative flex w-10 shrink-0 flex-col overflow-y-auto py-1 scrollbar-sleek data-[scroll-fade=both]:[mask-image:linear-gradient(to_bottom,transparent,#000_20px,#000_calc(100%-20px),transparent)] data-[scroll-fade=bottom]:[mask-image:linear-gradient(to_bottom,#000_calc(100%-20px),transparent)] data-[scroll-fade=top]:[mask-image:linear-gradient(to_bottom,transparent,#000_20px)]"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          return
        }
        // The menu would read these keys as typeahead and item moves.
        event.stopPropagation()
        const tabs = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')]
        const index = event.target instanceof HTMLElement ? tabs.indexOf(event.target) : -1
        const move = (next: number) => {
          event.preventDefault()
          const target = tabs[(next + tabs.length) % tabs.length]
          // Plain focus also scrolls the menu around the rail; the reveal then clears the fade.
          target?.focus()
          if (target) {
            revealAgent(event.currentTarget, target)
          }
        }
        if (event.key === 'ArrowUp' && index === 0 && onLeaveUp) {
          event.preventDefault()
          onLeaveUp()
        } else if (event.key === 'ArrowDown') {
          move(index + 1)
        } else if (event.key === 'ArrowUp') {
          move(index - 1)
        } else if (event.key === 'Home') {
          move(0)
        } else if (event.key === 'End') {
          move(tabs.length - 1)
        } else if ((event.key === 'Tab' && !event.shiftKey) || event.key === 'ArrowRight') {
          // Without a search to take focus, Tab moves on as usual.
          if (focusSearch(event.currentTarget) || event.key === 'ArrowRight') {
            event.preventDefault()
          }
        } else if (onLeaveUp && event.key === 'Tab' && event.shiftKey) {
          event.preventDefault()
          onLeaveUp()
        }
      }}
    >
      {blankTerminal ? (
        <>
          <AgentDefaultContextMenu
            isDefault={blankTerminal.isDefault ?? false}
            onSetDefault={blankTerminal.onSetDefault}
          >
            <AgentPickerRailTab
              label={blankTerminal.label}
              selected={pane === null}
              onClick={blankTerminal.onSelect}
            >
              <SquareTerminal className="size-4" />
            </AgentPickerRailTab>
          </AgentDefaultContextMenu>
          <div aria-hidden className="mx-2 my-1 h-px shrink-0 bg-border" />
        </>
      ) : null}
      {entries.map((entry) => {
        const missing = entry.surfaces.length === 0
        return (
          <AgentDefaultContextMenu
            key={entry.agent}
            isDefault={defaultAgent === entry.agent}
            onSetDefault={onSetDefault && !missing ? () => onSetDefault(entry.agent) : undefined}
          >
            <AgentPickerRailTab
              label={entry.label}
              selected={entry.agent === pane}
              missing={missing}
              onClick={() => onSelect(entry.agent)}
            >
              <AgentVariantIcon agent={entry.agent} size={16} />
            </AgentPickerRailTab>
          </AgentDefaultContextMenu>
        )
      })}
    </div>
  )
}

function AgentPickerRailTab({
  label,
  selected,
  missing,
  onClick,
  children,
  ...trigger
}: ComponentProps<'button'> & {
  label: string
  selected: boolean
  missing?: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      // The context menu trigger above hands its handlers through here.
      {...trigger}
      type="button"
      role="tab"
      tabIndex={selected ? 0 : -1}
      aria-selected={selected}
      aria-label={label}
      // Why: a click keeps focus, and typing, in the search field.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      className={cn(
        'relative grid h-[30px] w-full shrink-0 place-items-center outline-none transition-[color,opacity] focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset',
        // The selected agent's only mark: a thin line on the rail's inner edge.
        selected
          ? 'text-foreground after:absolute after:inset-y-1.5 after:right-0 after:w-0.5 after:rounded-full after:bg-foreground'
          : 'text-muted-foreground hover:text-foreground',
        missing && (selected ? 'opacity-60' : 'opacity-40 hover:opacity-70')
      )}
    >
      {children}
    </button>
  )
}

/** The form holds Blank Terminal: its one checked row, which closes as a current model row does. */
export function AgentPickerBlankTerminalPane({
  label,
  disabled,
  onClose
}: {
  label: string
  disabled?: boolean
  onClose: () => void
}) {
  return (
    <Command
      ref={focusOnMount}
      surface="inline"
      density="model"
      data-agent-picker-blank-terminal=""
      // Why: the model rows' selection surface.
      data-agent-launch-setup=""
      onKeyDown={(event) => event.stopPropagation()}
    >
      <CommandList className="scroll-py-0">
        <CommandGroup>
          <CommandItem
            value="blank"
            selection="palette"
            disabled={disabled}
            data-current
            onSelect={onClose}
          >
            <span className="min-w-0 flex-1 truncate">{label}</span>
            <span className="flex size-3.5 shrink-0 items-center justify-center">
              <Check className="size-3.5 text-muted-foreground" />
            </span>
          </CommandItem>
        </CommandGroup>
      </CommandList>
    </Command>
  )
}
