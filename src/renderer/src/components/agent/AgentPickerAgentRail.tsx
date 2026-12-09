import { AgentRailIcon, useAgentPickerStatusLabels } from './agent-picker-status-labels'
import { useState, type ComponentProps, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Check, SquareTerminal } from 'lucide-react'
import { Command, CommandGroup, CommandItem, CommandList } from '@/components/ui/command'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { AgentDefaultContextMenu } from './agent-combobox-items'
import { bindAgentRailScroll, revealAgent } from './agent-picker-rail-scroll'
import type { AgentPickerChoice } from './agent-picker-search-rows'
import type { AgentPickerEntry } from '../../../../shared/agent-launch/picker/agent-launch-picker'

type Agent = AgentPickerEntry['agent']

// The Blank Terminal pane has no search; its list takes focus instead. False when the pane has neither.
const focusSearch = (from: Element, onlyFollowing = false) => {
  const picker = from.closest<HTMLElement>('[data-agent-launch-picker]')
  const target = picker?.querySelector<HTMLElement>(
    '[cmdk-input]:not(:disabled), [data-agent-picker-blank-terminal]'
  )
  if (
    !target ||
    (onlyFollowing && !(from.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING))
  ) {
    return false
  }
  // Why: preventScroll keeps the model list still; only the picker scrolls, so typing stays visible.
  target.focus({ preventScroll: true })
  if (picker) {
    const box = picker.getBoundingClientRect()
    const at = target.getBoundingClientRect()
    picker.scrollTop += Math.min(0, at.top - box.top) + Math.max(0, at.bottom - box.bottom)
  }
  return true
}

const TABBABLE_SELECTOR =
  'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'

// Forward Tab from any rail tab (even an arrow-focused one before the selected tab) leaves the rail.
const focusAfterRail = (rail: Element) => {
  if (focusSearch(rail, true)) {
    return true
  }
  const picker = rail.closest<HTMLElement>('[data-agent-launch-picker]')
  if (!picker) {
    return false
  }
  const tabbable = [...picker.querySelectorAll<HTMLElement>(TABBABLE_SELECTOR)].filter(
    (el) => el.getClientRects().length > 0 && !el.closest('[inert]')
  )
  const next = tabbable.find((el) =>
    Boolean(rail.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)
  )
  if (next) {
    next.focus()
    return true
  }
  if (rail.closest('[role="menu"]') && tabbable[0] && !rail.contains(tabbable[0])) {
    tabbable[0].focus()
    return true
  }
  return false
}

/** The tallest model list cap (search + ~224–233px list) and a footer row, in px. */
const LIST_CAP_PX = 272
const LIST_CAP_HEIGHT = `${LIST_CAP_PX / 16}rem`
export const AGENT_PICKER_FOOTER_ROW_HEIGHT = 41

/**
 * The picker body's one bounded height for every agent and state (full list, short list, loading,
 * errors): the list cap plus room for the rows around the rail. Extra agents scroll inside the rail.
 */
export function agentPickerBodyHeight(footerPx: number) {
  return `calc(${LIST_CAP_HEIGHT} + ${footerPx}px)`
}

/** Switcher geometry matching the approved mock: 38px search + 6x36px list + 38px footer = 292px. */
export const SWITCHER_GEOMETRY = { body: 292, search: 38, footer: 38, row: 36, list: 216 } as const
export type AgentPickerRailVariant = 'launch' | 'switcher'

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
  variant?: AgentPickerRailVariant
  /** Returns why a rail agent is locked out, or null when selectable. */
  agentDisabledReason?: (entry: AgentPickerEntry) => string | null
}

/**
 * Where a pane puts its search and models: beside the rail. The rail stays mounted while keyed
 * panes swap, so its focus and scroll survive a change of agent.
 */
export function useAgentPickerRailPane() {
  const [slot, setSlot] = useState<HTMLElement | null>(null)
  const [searchSlot, setSearchSlot] = useState<HTMLElement | null>(null)
  const [sideSlot, setSideSlot] = useState<HTMLElement | null>(null)
  return {
    paneRef: setSlot,
    searchRef: setSearchSlot,
    searchSlot,
    sideRef: setSideSlot,
    sideSlot,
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
    const selectedTab = event.currentTarget.querySelector<HTMLElement>(
      '[role="tab"][aria-selected="true"]'
    )
    if (
      !selectedTab ||
      selectedTab.getClientRects().length === 0 ||
      !(selectedTab.compareDocumentPosition(event.target) & Node.DOCUMENT_POSITION_FOLLOWING)
    ) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    selectedTab.focus()
  }
}

/** Agents in a left rail beside their pane (search and models); picking one only browses it. */
export function AgentPickerAgentRail({
  paneRef,
  searchRef,
  sideRef,
  searching,
  listPx,
  variant = 'launch',
  ...rail
}: AgentPickerAgentRailProps & {
  paneRef: (node: HTMLElement | null) => void
  searchRef?: (node: HTMLElement | null) => void
  /** A column docked right of the models (the effort levels); hidden while searching all agents. */
  sideRef?: (node: HTMLElement | null) => void
  searching?: boolean
  /** The model list's exact height; the body then hugs it instead of holding one height. */
  listPx?: number
}) {
  const isSwitcher = variant === 'switcher'
  return (
    // The picker body holds one height (agentPickerBodyHeight); this row takes what its footers leave.
    <div className={isSwitcher ? 'flex shrink-0 flex-col' : 'flex min-h-28 flex-1 flex-col'}>
      {searchRef ? (
        <div ref={searchRef} className={isSwitcher ? 'shrink-0' : 'shrink-0 px-2 pt-2 pb-1.5'} />
      ) : null}
      <div
        className={
          isSwitcher
            ? 'flex min-h-0 flex-1'
            : cn('flex min-h-0 flex-1 pr-2 pb-1.5', searching && 'pl-2')
        }
        style={
          listPx
            ? { height: isSwitcher ? `${listPx}px` : `calc(${listPx}px + 0.375rem)`, flex: 'none' }
            : undefined
        }
      >
        <div
          className={cn(
            'relative shrink-0',
            // 8px + 30px tab + 8px aligns launch rail tiles with search's px-2 inset and keeps equal gutters on both sides.
            isSwitcher ? 'w-10' : cn('w-[46px]', searching && 'hidden')
          )}
        >
          <AgentPickerAgentList {...rail} variant={variant} />
        </div>
        <div
          className={cn(
            'relative min-w-0 flex-1 overflow-hidden',
            isSwitcher
              ? 'border-l border-border'
              : cn('rounded-lg', searching ? 'bg-transparent' : 'bg-muted/55')
          )}
        >
          <div
            ref={paneRef}
            // The setup panel's surface marker, so portaled model rows keep its flat highlight.
            data-agent-launch-setup=""
            // The list fills the height below search; short lists, loading and errors sit at its top.
            className="absolute inset-0 flex flex-col [&_[cmdk-list]]:h-auto [&_[cmdk-list]]:max-h-none [&_[cmdk-list]]:min-h-0! [&_[cmdk-list]]:flex-1 [&>[cmdk-root]]:overflow-y-auto [&>[cmdk-root]]:scrollbar-sleek"
          />
        </div>
        {sideRef ? (
          <div
            ref={sideRef}
            className={cn(
              'ml-1.5 flex w-44 shrink-0 flex-col overflow-hidden rounded-lg bg-muted/55 empty:hidden',
              searching && 'hidden'
            )}
          />
        ) : null}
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
  matchingAgents,
  onLeaveUp,
  variant = 'launch',
  agentDisabledReason
}: AgentPickerAgentRailProps) {
  const t = useTranslate()
  const statusLabels = useAgentPickerStatusLabels()
  const isSwitcher = variant === 'switcher'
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
      // oxlint-disable-next-line renderer-scrollbar-style/require-styled-vertical-scrollbar -- rail uses edge fades instead of visible scrollbars
      className="absolute inset-0 flex flex-col overflow-x-hidden overflow-y-auto py-1 scrollbar-none data-[scroll-fade=both]:[mask-image:linear-gradient(to_bottom,transparent,#000_20px,#000_calc(100%-20px),transparent)] data-[scroll-fade=bottom]:[mask-image:linear-gradient(to_bottom,#000_calc(100%-20px),transparent)] data-[scroll-fade=top]:[mask-image:linear-gradient(to_bottom,transparent,#000_20px)]"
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
        if (
          onLeaveUp &&
          ((event.key === 'ArrowUp' && index === 0) || (event.key === 'Tab' && event.shiftKey))
        ) {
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
        } else if (event.key === 'ArrowRight') {
          focusSearch(event.currentTarget)
          event.preventDefault()
        } else if (event.key === 'Tab' && !event.shiftKey && focusAfterRail(event.currentTarget)) {
          event.preventDefault()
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
              variant={variant}
              onClick={blankTerminal.onSelect}
            >
              <SquareTerminal className="size-[18px]" />
            </AgentPickerRailTab>
          </AgentDefaultContextMenu>
          <div
            aria-hidden
            className={isSwitcher ? 'mx-2 my-1 h-px shrink-0 bg-border' : 'h-1 shrink-0'}
          />
        </>
      ) : null}
      {entries.map((entry) => {
        const missing = entry.surfaces.length === 0
        const matched = matchingAgents?.includes(entry.agent) ?? false
        const status = statusLabels?.get(entry.agent)
        const disabledReason = agentDisabledReason?.(entry) ?? undefined
        return (
          <AgentDefaultContextMenu
            key={entry.agent}
            isDefault={defaultAgent === entry.agent}
            onSetDefault={
              onSetDefault && !missing && !disabledReason
                ? () => onSetDefault(entry.agent)
                : undefined
            }
          >
            <AgentPickerRailTab
              label={status ? `${entry.label} · ${status}` : entry.label}
              selected={entry.agent === pane}
              missing={missing}
              dimmed={Boolean(matchingAgents?.length) && !matched}
              matched={matched}
              disabledReason={disabledReason}
              variant={variant}
              onClick={() => onSelect(entry.agent)}
            >
              <AgentRailIcon agent={entry.agent} status={status} />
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
  disabledReason,
  variant = 'launch',
  onClick,
  children,
  ...trigger
}: ComponentProps<'button'> & {
  label: string
  selected: boolean
  missing?: boolean
  dimmed?: boolean
  matched?: boolean
  disabledReason?: string
  variant?: AgentPickerRailVariant
  onClick: () => void
  children: ReactNode
}) {
  const isSwitcher = variant === 'switcher'
  const tooltipLabel = disabledReason ?? label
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
          aria-disabled={disabledReason ? true : undefined}
          aria-label={tooltipLabel}
          data-dim={dimmed || undefined}
          data-match={matched || undefined}
          // Why: a click keeps focus, and typing, in the search field.
          onMouseDown={(event) => event.preventDefault()}
          onClick={disabledReason ? undefined : onClick}
          className={cn(
            'relative mx-auto grid size-[30px] shrink-0 place-items-center rounded-[8px] outline-none transition-[color,background-color,opacity] focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset',
            disabledReason
              ? 'cursor-default text-foreground opacity-40'
              : cn(
                  'cursor-pointer',
                  selected
                    ? 'bg-foreground/8 text-foreground'
                    : isSwitcher
                      ? 'text-foreground hover:bg-foreground/4'
                      : 'text-muted-foreground hover:bg-foreground/4 hover:text-foreground',
                  !isSwitcher &&
                    missing &&
                    (selected ? 'opacity-60' : 'opacity-40 hover:opacity-70'),
                  dimmed && 'opacity-25 hover:opacity-[.78]'
                )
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
        {tooltipLabel}
      </TooltipContent>
    </Tooltip>
  )
}

/** The form holds Blank Terminal: its one checked row, which closes as a current model row does. */
export function AgentPickerBlankTerminalPane(props: {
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
            disabled={props.disabled}
            data-current
            onSelect={props.onClose}
          >
            <span className="min-w-0 flex-1 truncate">{props.label}</span>
            <span className="flex size-3.5 shrink-0 items-center justify-center">
              <Check className="size-3.5 text-muted-foreground" />
            </span>
          </CommandItem>
        </CommandGroup>
      </CommandList>
    </Command>
  )
}
