import { useRef, useState, type ReactNode, type Ref } from 'react'
import { Command, CommandInput, CommandList } from '@/components/ui/command'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { AgentLaunchPickerPane } from './AgentLaunchPickerPane'
import { useScrollRevealScrollbar } from './launch-picker/agent-picker-rail-scroll'
import {
  AGENT_PICKER_FOOTER_ROW_HEIGHT,
  AgentPickerAgentRail,
  agentPickerBodyHeight,
  AgentPickerBlankTerminalPane,
  returnToAgentRail,
  SWITCHER_GEOMETRY,
  useAgentPickerRailPane,
  type AgentPickerAgentRailProps,
  type AgentPickerRailVariant
} from './launch-picker/AgentPickerAgentRail'
import {
  AgentPickerChoiceRows,
  AgentPickerCommandChoices,
  AgentPickerEmptySearch,
  choiceMatches,
  type AgentPickerChoice,
  type CustomChatTab
} from './agent-picker-search-rows'
import { useRetiredAgentPickerDrafts } from './AgentLaunchPickerMenu'
import {
  agentPickerOpeningAgent,
  listAgentPickerEntries
} from '../../../../shared/agent-launch/picker/agent-launch-picker-listing'
import { agentMenuRowReady } from '../../../../shared/agent-launch/picker/agent-launch-picker-rows'
import type {
  AgentPickerDraft,
  AgentPickerDraftOwner,
  AgentPickerEntry,
  AgentPickerSurface
} from '../../../../shared/agent-launch/picker/agent-launch-picker'

type Agent = AgentPickerEntry['agent']

// A search can mount after the popover has taken focus. It can also be built again while it has the
// focus, once the host has answered, which leaves the focus on the page's body.
function focusLoadedSearch(input: HTMLInputElement | null) {
  const active = input?.ownerDocument.activeElement
  if (
    input &&
    (active === input.ownerDocument.body || active === input.closest('[role="dialog"]'))
  ) {
    input.focus({ preventScroll: true })
  }
}

function PopoverChoices({
  choices,
  disabled
}: {
  choices: readonly AgentPickerChoice[]
  disabled?: boolean
}) {
  const t = useTranslate()
  const [query, setQuery] = useState('')
  const label = t('agentPicker.searchAgents', 'Search agents…')
  const rows = choices.filter((choice) => choiceMatches(choice, query))
  return (
    <Command label={label} surface="inline" density="switcher" shouldFilter={false}>
      <CommandInput
        ref={focusLoadedSearch}
        variant="switcher"
        placeholder={label}
        aria-label={label}
        value={query}
        onValueChange={setQuery}
      />
      <CommandList>
        <AgentPickerEmptySearch
          mode={rows.length ? 'none' : 'search'}
          switcher
          label={t(
            'auto.components.agent.AgentCombobox.579c768bde',
            'No agents match your search.'
          )}
        />
        <AgentPickerCommandChoices choices={rows} disabled={disabled} />
      </CommandList>
    </Command>
  )
}

/** Height the effort column needs past the list cap: Default + levels, Ultracode and Fast without clipping. */
const EFFORT_COLUMN_EXTRA_PX = 96

export type AgentLaunchPickerDropdownPick = (
  agent: Agent,
  /** Absent when the user picked the agent itself, which keeps the form's own setup. */
  draft?: AgentPickerDraft,
  entry?: AgentPickerEntry,
  /** Set when the user named where the agent opens. */
  surface?: AgentPickerSurface,
  /** The user chose the draft's permission in this pane, even one it already showed. */
  permissionPicked?: boolean,
  /** The user picked a model (row, Enter or search), even the one already shown. */
  modelPicked?: boolean
) => void

export type AgentLaunchPickerDropdownProps = {
  entries: AgentPickerEntry[]
  /** The agent the form holds now. */
  agent: Agent | null
  /** The agent already running, which the picker opens on and keeps listed though no row is ready. */
  keptAgent?: Agent
  value?: AgentPickerDraft
  draftForEntry?: (entry: AgentPickerEntry) => AgentPickerDraft
  draftScope: AgentPickerDraftOwner
  disabled?: boolean
  /** Holds picks while a live option write runs; option rows stay focusable but ignore edits. */
  optionWriteInFlight?: boolean
  selectAgentOnTab?: boolean
  /** Rail tabs and search agent rows only browse; picking a model commits. */
  browseOnTab?: boolean
  /** Lists older models with the rest instead of folding them. */
  flatModelList?: boolean
  initialQuery?: string
  searchInputRef?: Ref<HTMLInputElement>
  defaultAgent?: Agent | 'blank' | null
  onSetDefault?: (agent: Agent) => void
  /** The agent whose pane is showing, so its catalog loads. */
  onPaneChange: (agent: Agent) => void
  onSearchQueryChange?: (query: string) => void
  suppressEmptySearch?: boolean
  modelListHeader?: ReactNode
  onPick: AgentLaunchPickerDropdownPick
  onClose: () => void
  /** Rows under the card that are not agents; `leading` ones go over the agent rail instead. */
  choices?: readonly AgentPickerChoice[]
  /** A tile atop the agent rail, also listed by search; current when the form holds no agent. */
  blankTerminal?: AgentPickerChoice
  /** Visual variant; `switcher` matches the in-chat switcher mock with a fixed whole-row list. */
  variant?: AgentPickerRailVariant
  /** True when mounted inside a popover instead of `DropdownMenuContent`, so fallback avoids menu items. */
  inPopover?: boolean
  effortDefault?: boolean
  /** Returns why a rail agent is locked out, or null when selectable. */
  agentDisabledReason?: (entry: AgentPickerEntry) => string | null
  /** A row under the setup. */
  footer?: ReactNode
  /** Placeholder rail tiles while the agent list loads. */
  loadingAgents?: number
}

function AgentPickerChoicesOnly(props: AgentLaunchPickerDropdownProps) {
  const t = useTranslate()
  if (!props.selectAgentOnTab) {
    const { blankTerminal, choices = [] } = props
    const blankChecked = props.agent === null && blankTerminal?.checked !== false
    const rows = blankTerminal ? [{ ...blankTerminal, checked: blankChecked }, ...choices] : choices
    return rows.length ? (
      <AgentPickerChoiceRows alone choices={rows} disabled={props.disabled} />
    ) : null
  }
  if (props.inPopover) {
    return (
      <>
        {props.choices?.length ? (
          <PopoverChoices choices={props.choices} disabled={props.disabled} />
        ) : (
          <div role="status" className="px-2.5 py-2 text-xs text-muted-foreground">
            {t('auto.components.tab.bar.QuickLaunchButton.e518f544b1', 'No agents detected')}
          </div>
        )}
        {props.footer}
      </>
    )
  }
  return props.choices?.length ? (
    props.choices.map((choice) => (
      <DropdownMenuItem key={choice.id} onSelect={choice.onSelect}>
        {choice.icon}
        {choice.label}
      </DropdownMenuItem>
    ))
  ) : (
    <DropdownMenuItem disabled>
      {t('auto.components.tab.bar.QuickLaunchButton.e518f544b1', 'No agents detected')}
    </DropdownMenuItem>
  )
}

/** A form's agent dropdown: the agent rail beside the shared setup card, then where the agent opens. */
export function AgentLaunchPickerDropdown(props: AgentLaunchPickerDropdownProps) {
  const { entries, agent, draftScope, onPaneChange, blankTerminal, variant = 'launch' } = props
  const isSwitcher = variant === 'switcher'
  const tabs = props.choices?.filter((choice): choice is CustomChatTab =>
    Boolean(choice.customChat)
  )
  const leadingChoices = props.choices?.filter((choice) => choice.leading)
  const underChoices = props.choices?.filter(
    (choice) => !choice.leading && !choice.searchOnly && !choice.customChat
  )
  const searchChoices = props.choices?.filter((choice) => choice.leading || choice.searchOnly)
  // A rail tab adds no row, so it must not add height.
  const rowChoiceCount = (props.choices?.length ?? 0) - (tabs?.length ?? 0)
  const leadingRows = useRef<HTMLDivElement>(null)
  useRetiredAgentPickerDrafts(entries, draftScope, 'select')
  const [paneAgent, setPaneAgent] = useState<string | null>(() =>
    agentPickerOpeningAgent(entries, agent, props.keptAgent)
  )
  // Carries a cross-agent search pick into the newly mounted pane so async form writes can't show a stale model.
  const [searchPick, setSearchPick] = useState<AgentPickerDraft>()
  const railPane = useAgentPickerRailPane()
  // A typed-in query opens on an agent's search instead.
  const [terminalPane, setTerminalPane] = useState(
    () =>
      Boolean(blankTerminal) &&
      blankTerminal?.checked !== false &&
      agent === null &&
      !props.initialQuery
  )
  // A typed-in query seeds only the first pane; switching agents starts a clean search.
  const [switched, setSwitched] = useState(false)
  const [searching, setSearching] = useState(() => Boolean(props.initialQuery?.trim()))
  const [matchingAgents, setMatchingAgents] = useState<readonly string[]>([])
  const scrollReveal = useScrollRevealScrollbar()
  // Why: the keyed pane remounts its search, so a switch made from search focuses the new one.
  const [focusSearch, setFocusSearch] = useState(false)
  const builtIn =
    entries.find((entry) => entry.agent === paneAgent) ??
    entries.find((entry) => entry.rows.some(agentMenuRowReady)) ??
    entries.find((entry) => entry.surfaces.length > 0) ??
    entries[0]
  const tab = tabs?.find((candidate) => (switched ? candidate.id === paneAgent : candidate.checked))
  const pane = tab ?? builtIn ?? tabs?.[0]
  if (!pane) {
    return <AgentPickerChoicesOnly {...props} />
  }
  const paneId = 'customChat' in pane ? pane.id : pane.agent
  const showPane = (
    next: Agent | CustomChatTab,
    fromSearch: boolean,
    picked?: AgentPickerDraft
  ) => {
    const nextId = typeof next === 'string' ? next : next.id
    setTerminalPane(false)
    setFocusSearch(fromSearch)
    setSearchPick(picked)
    setPaneAgent(nextId)
    setSwitched(true)
    if (nextId !== paneId) {
      setSearching(false)
      props.onSearchQueryChange?.('')
    }
    if (typeof next === 'string') {
      onPaneChange(next)
    }
  }
  const chatTabs = tabs?.map((choice) => ({
    ...choice,
    onSelect: (pickedModel = false) => {
      showPane(choice, Boolean(railPane.searchSlot?.contains(document.activeElement)))
      if (
        !pickedModel &&
        !props.disabled &&
        !props.browseOnTab &&
        props.selectAgentOnTab &&
        !choice.checked
      ) {
        choice.customChat.selectAgent?.()
      }
    }
  }))
  const listedEntries = listAgentPickerEntries(entries, '', [
    builtIn?.agent,
    props.keptAgent,
    agent
  ])
  const railEntries = searching
    ? entries.filter(
        (entry) => listedEntries.includes(entry) || matchingAgents.includes(entry.agent)
      )
    : listedEntries
  const rail: AgentPickerAgentRailProps = {
    entries: props.loadingAgents ? [] : railEntries,
    pane: terminalPane ? null : paneId,
    unselected: blankTerminal?.checked === false && !switched && !tab,
    chatTabs,
    blankTerminal,
    defaultAgent: props.defaultAgent,
    onSetDefault: props.onSetDefault,
    matchingAgents: isSwitcher && searching ? matchingAgents : undefined,
    agentDisabledReason: props.agentDisabledReason,
    loadingAgents: props.loadingAgents,
    onSelect: (next) => {
      const nextEntry = entries.find((entry) => entry.agent === next)
      if (nextEntry && props.agentDisabledReason?.(nextEntry)) {
        return
      }
      // A rail click keeps focus where it was (the tab's mousedown is prevented).
      showPane(next, Boolean(railPane.searchSlot?.contains(document.activeElement)))
      if (
        props.selectAgentOnTab &&
        !props.browseOnTab &&
        next !== agent &&
        nextEntry?.surfaces.length
      ) {
        props.onPick(next)
      }
    },
    onLeaveUp: leadingChoices?.length
      ? () =>
          [...(leadingRows.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])]
            .at(-1)
            ?.focus()
      : undefined
  }
  const hasPermissions = entries.some((entry) => Boolean(entry.keptSetup?.permissions))
  const hasOpenAs = !props.selectAgentOnTab && entries.some((entry) => !entry.textGeneration)
  return (
    <div
      {...scrollReveal}
      // Why: search and two model rows stay whole in a short window; the menu scrolls instead.
      className="scrollbar-sleek flex min-h-0 flex-col overflow-x-hidden overflow-y-auto [&_[cmdk-list]]:min-h-18 [&_[cmdk-root]]:min-h-28"
      // Room for the rows around the rail: leading and trailing choices, effort, permission, Open as.
      style={
        isSwitcher
          ? undefined
          : {
              height: agentPickerBodyHeight(
                // Effort sits in its own column; the footer holds permission and Open in.
                AGENT_PICKER_FOOTER_ROW_HEIGHT *
                  ((hasPermissions ? 1 : 0) + (hasOpenAs ? 1 : 0) + rowChoiceCount) +
                  EFFORT_COLUMN_EXTRA_PX
              )
            }
      }
      data-agent-launch-picker="true"
      onKeyDownCapture={returnToAgentRail}
    >
      {leadingChoices?.length ? (
        <AgentPickerChoiceRows
          ref={leadingRows}
          top
          choices={leadingChoices}
          disabled={props.disabled}
          onLeaveDown={() =>
            leadingRows.current?.parentElement
              ?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
              ?.focus()
          }
        />
      ) : null}
      <AgentPickerAgentRail
        {...rail}
        variant={variant}
        paneRef={railPane.paneRef}
        searchRef={terminalPane && blankTerminal ? undefined : railPane.searchRef}
        sideRef={isSwitcher || (terminalPane && blankTerminal) ? undefined : railPane.sideRef}
        searching={searching}
        listPx={isSwitcher ? SWITCHER_GEOMETRY.list : undefined}
      />
      {terminalPane && blankTerminal ? (
        railPane.frame(
          <AgentPickerBlankTerminalPane
            label={blankTerminal.label}
            disabled={props.disabled}
            onClose={props.onClose}
          />
        )
      ) : (
        // Why keyed: each agent's pane owns its own kept setup and search.
        <AgentLaunchPickerPane
          key={paneId}
          {...props}
          choices={underChoices}
          leadingChoices={searchChoices}
          chatTabs={chatTabs}
          initialQuery={switched ? '' : props.initialQuery}
          entry={pane}
          focusSearch={focusSearch}
          searchInputRef={props.searchInputRef ?? (props.inPopover ? focusLoadedSearch : undefined)}
          searchPick={searchPick?.agent === paneId ? searchPick : undefined}
          onShowAgent={(next, picked) => showPane(next, true, picked)}
          onSearchQueryChange={(query) => {
            setSearching(query.trim().length > 0)
            props.onSearchQueryChange?.(query)
          }}
          suppressEmptySearch={'customChat' in pane ? false : props.suppressEmptySearch}
          modelListHeader={'customChat' in pane ? null : props.modelListHeader}
          onSearchMatches={setMatchingAgents}
          frame={railPane.frame}
          searchSlot={railPane.searchSlot}
          effortSlot={isSwitcher ? null : railPane.sideSlot}
        />
      )}
      {props.footer}
    </div>
  )
}
