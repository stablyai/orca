import { useId, useState, type ComponentProps, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Check, SquareTerminal } from 'lucide-react'
import { AgentVariantIcon } from '@/components/agent/icons/AgentVariantIcon'
import { Command, CommandGroup, CommandItem, CommandList } from '@/components/ui/command'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { AgentDefaultContextMenu } from './agent-combobox-items'
import type { AgentPickerChoice } from './agent-picker-search-rows'
import type { AgentPickerEntry } from '../../../../shared/agent-launch/picker/agent-launch-picker'

type Agent = AgentPickerEntry['agent']

// The Blank Terminal pane has no search; its list takes focus instead. False when the pane has neither.
const focusSearch = (from: Element) => {
  const picker = from.closest<HTMLElement>('[data-agent-launch-picker]')
  const target = picker?.querySelector<HTMLElement>(
    '[cmdk-input]:not(:disabled), [data-agent-picker-blank-terminal]'
  )
  // Why: preventScroll keeps the model list still; only the picker scrolls, so typing stays visible.
  target?.focus({ preventScroll: true })
  if (picker && target) {
    const box = picker.getBoundingClientRect()
    const at = target.getBoundingClientRect()
    picker.scrollTop += Math.min(0, at.top - box.top) + Math.max(0, at.bottom - box.bottom)
  }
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

/** How long after a wheel or touch its scroll events still count as the user's (smooth scrolling trails it). */
const USER_SCROLL_SETTLE_MS = 400

// The browsed agent stays in view as the menu settles its height; the user's own scrolling is left alone.
export const bindAgentRailScroll = (rail: HTMLElement | null) => {
  if (!rail) {
    return
  }
  // Once the user scrolls the rail themselves, layout changes keep their offset instead of an agent.
  let userScrolled = false
  let userOffset = 0
  // Why: reveals, focus and resize clamps fire scroll too; only scrolls during the user's own gesture count.
  let inputAt = Number.NEGATIVE_INFINITY
  let dragging = false
  let height = rail.clientHeight
  // Where the rail's own reveal or restore left it; that scroll is never the user's, even mid-drag.
  let ownTop: number | null = null
  const endDrag = () => {
    dragging = false
  }
  const endGesture = () => {
    endDrag()
    inputAt = Number.NEGATIVE_INFINITY
  }
  // A press on an agent picks it rather than scrolling; only the rail itself (its scrollbar) counts.
  const onUserScroll = (event: Event) => {
    // A wheel pushing past the rail's end moves nothing, so it starts no gesture.
    const stuck =
      event instanceof WheelEvent &&
      (event.deltaY < 0
        ? rail.scrollTop <= 0
        : rail.scrollTop + rail.clientHeight >= rail.scrollHeight)
    if (!stuck && (event.type !== 'pointerdown' || event.target === rail)) {
      inputAt = event.timeStamp
      dragging ||= event.type === 'pointerdown'
    }
  }
  const settle = () => {
    // Why: a layout change ends a wheel or touch, so its reveal or restore isn't read back as the user's.
    inputAt = Number.NEGATIVE_INFINITY
    height = rail.clientHeight
    const from = rail.scrollTop
    // A keyboard-focused agent always stays in view; the browsed one only until the user scrolls.
    const focused = rail.querySelector<HTMLElement>('[role="tab"]:focus')
    const target =
      focused ??
      (userScrolled ? null : rail.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]'))
    if (target) {
      revealAgent(rail, target)
    } else {
      if (userScrolled) {
        // Why: a taller viewport clamps scrollTop; the user's offset comes back when it shrinks.
        rail.scrollTop = userOffset
      }
      markScrollEdges(rail)
    }
    // Why: a settle that moves nothing keeps the mark a pending reveal's scroll still needs.
    if (rail.scrollTop !== from) {
      ownTop = rail.scrollTop
    }
  }
  // Scroll fires only on a real move, so a gesture that moves nothing changes nothing.
  const onScroll = (event: Event) => {
    const clamped = rail.clientHeight !== height
    const own = rail.scrollTop === ownTop
    height = rail.clientHeight
    ownTop = null
    if (!clamped && !own && (dragging || event.timeStamp - inputAt < USER_SCROLL_SETTLE_MS)) {
      userScrolled = true
      userOffset = rail.scrollTop
    }
    markScrollEdges(rail)
  }
  const userInput = ['wheel', 'touchmove', 'pointerdown'] as const
  rail.addEventListener('scroll', onScroll, { passive: true })
  // A focused agent scrolls itself into view; that scroll isn't the user's offset.
  rail.addEventListener('focusin', endGesture)
  for (const type of userInput) {
    rail.addEventListener(type, onUserScroll, { passive: true })
  }
  // The scrollbar drag can end outside the rail.
  rail.ownerDocument.addEventListener('pointerup', endDrag)
  rail.ownerDocument.addEventListener('pointercancel', endDrag)
  const resized = new ResizeObserver(settle)
  resized.observe(rail)
  // Agents added or removed, or another one selected, move the browsed agent and what lies past each edge.
  const rows = new MutationObserver(settle)
  rows.observe(rail, { childList: true, subtree: true, attributeFilter: ['aria-selected'] })
  return () => {
    resized.disconnect()
    rows.disconnect()
    rail.ownerDocument.removeEventListener('pointerup', endDrag)
    rail.ownerDocument.removeEventListener('pointercancel', endDrag)
    rail.removeEventListener('focusin', endGesture)
    rail.removeEventListener('scroll', onScroll)
    for (const type of userInput) {
      rail.removeEventListener(type, onUserScroll)
    }
  }
}

/** Rail rows and padding and a footer row, in px, and the tallest model list cap (composer: search + 233px list). */
const RAIL_ROW_HEIGHT = 30
const RAIL_PADDING = 8
const RAIL_DIVIDER_HEIGHT = 9
const LIST_CAP_HEIGHT = '17rem'
export const AGENT_PICKER_FOOTER_ROW_HEIGHT = 41

/**
 * The picker body's one height for every agent and state (full list, short list, loading, errors):
 * the whole rail, or the list cap if taller, plus room for the rows under it.
 */
export function agentPickerBodyHeight(agents: number, blankTerminal: boolean, footerPx: number) {
  const rail =
    (agents + (blankTerminal ? 1 : 0)) * RAIL_ROW_HEIGHT +
    RAIL_PADDING +
    (blankTerminal ? RAIL_DIVIDER_HEIGHT : 0)
  return `calc(max(${LIST_CAP_HEIGHT}, ${rail}px) + ${footerPx}px)`
}

const focusOnMount = (node: HTMLElement | null) => node?.focus({ preventScroll: true })

export type AgentPickerAgentRailProps = {
  entries: AgentPickerEntry[]
  /** Null while the Blank Terminal tile is the selected agent. */
  pane: Agent | null
  blankTerminal?: AgentPickerChoice
  defaultAgent?: Agent | 'blank' | null
  onSetDefault?: (agent: Agent) => void
  onSelect: (agent: Agent) => void
  matchingAgents?: readonly string[]
  /** ArrowUp from the first agent, or Shift+Tab: the rows over the rail. */
  onLeaveUp?: () => void
}

/**
 * Where a pane puts its search and models: beside the rail. The rail stays mounted while keyed
 * panes swap, so its focus and scroll survive a change of agent.
 */
export function useAgentPickerRailPane() {
  const [slot, setSlot] = useState<HTMLElement | null>(null)
  const [searchSlot, setSearchSlot] = useState<HTMLElement | null>(null)
  return {
    paneRef: setSlot,
    searchRef: setSearchSlot,
    searchSlot,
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
    event.currentTarget.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus()
  }
}

/** Agents in a left rail beside their pane (search and models); picking one only browses it. */
export function AgentPickerAgentRail({
  paneRef,
  searchRef,
  ...rail
}: AgentPickerAgentRailProps & {
  paneRef: (node: HTMLElement | null) => void
  searchRef?: (node: HTMLElement | null) => void
}) {
  const panelId = useId()
  return (
    // The picker body holds one height (agentPickerBodyHeight); this row takes what its footers leave.
    <div className="flex min-h-28 flex-1 flex-col">
      {searchRef ? <div ref={searchRef} className="h-[38px] shrink-0" /> : null}
      <div className="flex min-h-0 flex-1">
        <div className="relative w-10 shrink-0">
          <AgentPickerAgentList {...rail} panelId={panelId} />
        </div>
        <div className="relative min-w-0 flex-1 border-l border-border">
          <div
            ref={paneRef}
            role="tabpanel"
            id={panelId}
            aria-labelledby={railTabId(panelId, rail.pane)}
            // The setup panel's surface marker, so portaled model rows keep its flat highlight.
            data-agent-launch-setup=""
            // The list fills the height below search; short lists, loading and errors sit at its top.
            className="absolute inset-0 flex flex-col [&_[cmdk-list]]:h-auto [&_[cmdk-list]]:max-h-none [&_[cmdk-list]]:min-h-0! [&_[cmdk-list]]:flex-1 [&>[cmdk-root]]:overflow-y-auto [&>[cmdk-root]]:scrollbar-sleek"
          />
        </div>
      </div>
    </div>
  )
}

/** Each rail tab's id, so the shared pane is labelled by whichever agent it shows. */
const railTabId = (panelId: string, agent: Agent | null) => `${panelId}-${agent ?? 'blank'}`

function AgentPickerAgentList({
  entries,
  pane,
  blankTerminal,
  defaultAgent,
  onSetDefault,
  onSelect,
  matchingAgents,
  onLeaveUp,
  panelId
}: AgentPickerAgentRailProps & { panelId: string }) {
  const t = useTranslate()
  return (
    <div
      ref={bindAgentRailScroll}
      // Whatever moves focus here (arrows, Shift+Tab, the rows above), the agent clears the edge fade.
      onFocus={(event) => {
        if (event.target instanceof HTMLElement && event.target.matches('[role="tab"]')) {
          revealAgent(event.currentTarget, event.target)
        }
      }}
      role="tablist"
      aria-orientation="vertical"
      aria-label={t('agentPicker.agents', 'Agents')}
      className="absolute inset-0 flex flex-col overflow-y-auto py-1 scrollbar-sleek data-[scroll-fade=both]:[mask-image:linear-gradient(to_bottom,transparent,#000_20px,#000_calc(100%-20px),transparent)] data-[scroll-fade=bottom]:[mask-image:linear-gradient(to_bottom,#000_calc(100%-20px),transparent)] data-[scroll-fade=top]:[mask-image:linear-gradient(to_bottom,transparent,#000_20px)]"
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
          tabs[(next + tabs.length) % tabs.length]?.focus()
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
              id={railTabId(panelId, null)}
              aria-controls={panelId}
              label={blankTerminal.label}
              selected={pane === null}
              onClick={blankTerminal.onSelect}
            >
              <SquareTerminal className="size-[18px]" />
            </AgentPickerRailTab>
          </AgentDefaultContextMenu>
          <div aria-hidden className="mx-2 my-1 h-px shrink-0 bg-border" />
        </>
      ) : null}
      {entries.map((entry) => {
        const missing = entry.surfaces.length === 0
        const matched = matchingAgents?.includes(entry.agent) ?? false
        return (
          <AgentDefaultContextMenu
            key={entry.agent}
            isDefault={defaultAgent === entry.agent}
            onSetDefault={onSetDefault && !missing ? () => onSetDefault(entry.agent) : undefined}
          >
            <AgentPickerRailTab
              id={railTabId(panelId, entry.agent)}
              aria-controls={panelId}
              label={entry.label}
              selected={entry.agent === pane}
              missing={missing}
              dimmed={Boolean(matchingAgents?.length) && !matched}
              matched={matched}
              onClick={() => onSelect(entry.agent)}
            >
              <AgentVariantIcon agent={entry.agent} size={18} />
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
  dimmed,
  matched,
  onClick,
  children,
  ...trigger
}: ComponentProps<'button'> & {
  label: string
  selected: boolean
  missing?: boolean
  dimmed?: boolean
  matched?: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          // The context menu trigger above hands its handlers through here.
          {...trigger}
          type="button"
          role="tab"
          tabIndex={selected ? 0 : -1}
          aria-selected={selected}
          aria-label={label}
          data-dim={dimmed || undefined}
          data-match={matched || undefined}
          // Why: a click keeps focus, and typing, in the search field.
          onMouseDown={(event) => event.preventDefault()}
          onClick={onClick}
          className={cn(
            'relative mx-auto grid size-[30px] shrink-0 place-items-center rounded-md outline-none transition-[color,background-color,opacity] focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset',
            // The selected agent sits on a faint rounded square, the model rows' highlight tone; hover a fainter one.
            selected
              ? 'bg-foreground/8 text-foreground'
              : 'text-muted-foreground hover:bg-foreground/4 hover:text-foreground',
            missing && (selected ? 'opacity-60' : 'opacity-40 hover:opacity-70'),
            dimmed && 'opacity-25 hover:opacity-[.78]'
          )}
        >
          {matched ? (
            <span className="absolute right-0.5 top-0.5 size-1 rounded-full bg-foreground/55" />
          ) : null}
          {children}
        </button>
      </TooltipTrigger>
      {/* Beside the rail, so the label never covers the list. */}
      <TooltipContent side="left" sideOffset={6}>
        {label}
      </TooltipContent>
    </Tooltip>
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
