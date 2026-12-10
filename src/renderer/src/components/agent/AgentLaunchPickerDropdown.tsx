import { useEffect, useRef, useState, type ReactNode, type Ref } from 'react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { AgentLaunchSetupPanel } from './AgentLaunchSetupPanel'
import { AgentLaunchOpenIn, offeredSurface } from './AgentLaunchOpenIn'
import { useScrollRevealScrollbar } from './agent-picker-rail-scroll'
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
} from './AgentPickerAgentRail'
import { AgentPickerChoiceRows, type AgentPickerChoice } from './agent-picker-search-rows'
import { useAgentPickerSetup } from './agent-launch-picker-drafts'
import { useRetiredAgentPickerDrafts } from './AgentLaunchPickerMenu'
import {
  acceptAgentPickerArguments,
  applyAgentPickerEdit
} from '../../../../shared/agent-launch/picker/agent-launch-picker-edits'
import { listAgentPickerEntries } from '../../../../shared/agent-launch/picker/agent-launch-picker-listing'
import { agentMenuRowReady } from '../../../../shared/agent-launch/picker/agent-launch-picker-rows'
import type { AgentPickerSetup } from '../../../../shared/agent-launch/picker/agent-launch-picker-search'
import {
  agentPickerDraft,
  type AgentPickerDraft,
  type AgentPickerDraftOwner,
  type AgentPickerEntry,
  type AgentPickerSurface
} from '../../../../shared/agent-launch/picker/agent-launch-picker'

type Agent = AgentPickerEntry['agent']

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
  permissionPicked?: boolean
) => void

type AgentLaunchPickerDropdownProps = {
  entries: AgentPickerEntry[]
  /** The agent the form holds now. */
  agent: Agent | null
  value?: AgentPickerDraft
  draftForEntry?: (entry: AgentPickerEntry) => AgentPickerDraft
  draftScope: AgentPickerDraftOwner
  disabled?: boolean
  selectAgentOnTab?: boolean
  initialQuery?: string
  searchInputRef?: Ref<HTMLInputElement>
  defaultAgent?: Agent | 'blank' | null
  onSetDefault?: (agent: Agent) => void
  /** The agent whose pane is showing, so its catalog loads. */
  onPaneChange: (agent: Agent) => void
  onPick: AgentLaunchPickerDropdownPick
  onClose: () => void
  /** Where the form's agent opens when the form decides it; Enter on a model keeps it. */
  shownSurface?: AgentPickerSurface
  /** Rows under the card that are not agents; `leading` ones go over the agent rail instead. */
  choices?: readonly AgentPickerChoice[]
  /** A tile atop the agent rail, also listed by search; current when the form holds no agent. */
  blankTerminal?: AgentPickerChoice
  /** Visual variant; `switcher` matches the in-chat switcher mock with a fixed whole-row list. */
  variant?: AgentPickerRailVariant
  effortDefault?: boolean
  /** Returns why a rail agent is locked out, or null when selectable. */
  agentDisabledReason?: (entry: AgentPickerEntry) => string | null
  /** A row under the setup. */
  footer?: ReactNode
}

/** A form's agent dropdown: the agent rail beside the shared setup card, then where the agent opens. */
export function AgentLaunchPickerDropdown(props: AgentLaunchPickerDropdownProps) {
  const t = useTranslate()
  const { entries, agent, draftScope, onPaneChange, blankTerminal, variant = 'launch' } = props
  const isSwitcher = variant === 'switcher'
  const leadingChoices = props.choices?.filter((choice) => choice.leading)
  const underChoices = props.choices?.filter((choice) => !choice.leading)
  const leadingRows = useRef<HTMLDivElement>(null)
  useRetiredAgentPickerDrafts(entries, draftScope, 'select')
  const [paneAgent, setPaneAgent] = useState<Agent | null>(() => {
    const ready = entries.filter((entry) => entry.rows.some(agentMenuRowReady))
    const pool = ready.length > 0 ? ready : entries
    return (
      pool.find((entry) => entry.agent === agent)?.agent ??
      pool.find((entry) => entry.surfaces.length > 0)?.agent ??
      pool[0]?.agent ??
      agent
    )
  })
  // Carries a cross-agent search pick into the newly mounted pane so async form writes can't show a stale model.
  const [searchPick, setSearchPick] = useState<AgentPickerDraft>()
  const railPane = useAgentPickerRailPane()
  // A typed-in query opens on an agent's search instead.
  const [terminalPane, setTerminalPane] = useState(
    () => Boolean(blankTerminal) && agent === null && !props.initialQuery
  )
  // A typed-in query seeds only the first pane; switching agents starts a clean search.
  const [switched, setSwitched] = useState(false)
  const [searching, setSearching] = useState(() => Boolean(props.initialQuery?.trim()))
  const [matchingAgents, setMatchingAgents] = useState<readonly string[]>([])
  const scrollReveal = useScrollRevealScrollbar()
  const refocusSearch = useRef(false)
  const pane =
    entries.find((entry) => entry.agent === paneAgent) ??
    entries.find((entry) => entry.rows.some(agentMenuRowReady)) ??
    entries.find((entry) => entry.surfaces.length > 0) ??
    entries[0]
  useEffect(() => {
    if (!refocusSearch.current) {
      return
    }
    refocusSearch.current = false
    railPane.searchSlot
      ?.querySelector<HTMLInputElement>('[cmdk-input]')
      ?.focus({ preventScroll: true })
  }, [pane?.agent, railPane.searchSlot])
  const showPane = (next: Agent, focusSearch = false, picked?: AgentPickerDraft) => {
    if (focusSearch && next !== pane.agent) {
      refocusSearch.current = true
    }
    setSearchPick(picked)
    setPaneAgent(next)
    setSwitched(true)
    if (next !== pane.agent) {
      setSearching(false)
    }
    onPaneChange(next)
  }
  if (!pane) {
    if (!props.selectAgentOnTab) {
      return null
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
  const listedEntries = listAgentPickerEntries(entries, '', pane.agent)
  const railEntries = searching
    ? entries.filter(
        (entry) => listedEntries.includes(entry) || matchingAgents.includes(entry.agent)
      )
    : listedEntries
  const rail: AgentPickerAgentRailProps = {
    entries: railEntries,
    pane: terminalPane ? null : pane.agent,
    blankTerminal,
    defaultAgent: props.defaultAgent,
    onSetDefault: props.onSetDefault,
    matchingAgents: isSwitcher && searching ? matchingAgents : undefined,
    agentDisabledReason: props.agentDisabledReason,
    onSelect: (next) => {
      const nextEntry = entries.find((entry) => entry.agent === next)
      if (nextEntry && props.agentDisabledReason?.(nextEntry)) {
        return
      }
      setTerminalPane(false)
      showPane(next)
      if (props.selectAgentOnTab && next !== agent) {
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
                  ((hasPermissions ? 1 : 0) + (hasOpenAs ? 1 : 0) + (props.choices?.length ?? 0)) +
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
          key={pane.agent}
          {...props}
          choices={underChoices}
          leadingChoices={leadingChoices}
          initialQuery={switched ? '' : props.initialQuery}
          entry={pane}
          searchPick={searchPick?.agent === pane.agent ? searchPick : undefined}
          onShowAgent={(next, picked) => showPane(next, true, picked)}
          onSearchQueryChange={(query) => setSearching(query.trim().length > 0)}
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

function AgentLaunchPickerPane(
  props: AgentLaunchPickerDropdownProps & {
    leadingChoices?: readonly AgentPickerChoice[]
    entry: AgentPickerEntry
    searchPick?: AgentPickerDraft
    /** Shows another agent's pane, for a search pick that keeps the dropdown open. */
    onShowAgent: (agent: Agent, picked?: AgentPickerDraft) => void
    onSearchQueryChange: (query: string) => void
    onSearchMatches: (agents: readonly string[]) => void
    frame: (search: ReactNode) => ReactNode
    searchSlot: HTMLElement | null
    effortSlot: HTMLElement | null
  }
) {
  const { entry, entries, agent, value, draftForEntry, onPick, onClose, onShowAgent } = props
  const t = useTranslate()
  const selected = value?.agent === entry.agent ? value : undefined
  const source = draftForEntry?.(entry)
  const setup = useAgentPickerSetup({
    entry,
    // Without a form source, the form's own value is what a kept setup must still derive from.
    initial: props.searchPick ?? source ?? selected,
    seed: props.searchPick ?? selected ?? source,
    surface: selected?.surface ?? source?.surface ?? props.searchPick?.surface,
    draftScope: props.draftScope,
    mode: 'select',
    open: true
  })
  const current = agent === entry.agent
  // Why: a form that keeps a permission apart from the agent must tell a chosen one from one only shown.
  const permissionPicked = useRef(false)
  /** Takes the pane's setup into the form; `surface` when the user named where it opens. */
  const commit = (close: boolean, surface?: AgentPickerSurface) => {
    const draft = setup.getDraft()
    if (!draft) {
      return
    }
    const accepted = acceptAgentPickerArguments(entry, draft)
    const picked = surface ? { ...accepted, surface } : accepted
    if (!setup.accept(picked, !close)) {
      return
    }
    onPick(entry.agent, picked, entry, surface, permissionPicked.current)
    if (close) {
      onClose()
    }
  }
  // The surface Enter and a model pick open with: the one switched on under Open in, if offered here.
  // Where the form decides the surface (a picked copy), the switch shows that one.
  const formSurface = current ? props.shownSurface : undefined
  const openSurface = offeredSurface(entry, formSurface ?? selected?.surface ?? setup.draft.surface)
  /** A model pick applies at once; `close` (Enter) also opens it the default way, as the filled button does. */
  const pickModel = (draft: AgentPickerDraft, close: boolean) => {
    setup.change(draft)
    // Where the form decides the surface, Enter opens there without naming one.
    commit(close, close && !formSurface ? openSurface : undefined)
  }
  const pickSearchResult = (result: AgentPickerSetup, close: boolean) => {
    const edit = { kind: 'choice' as const, patch: result.choices }
    if (result.entry.agent === entry.agent) {
      const draft = setup.getDraft()
      if (draft) {
        pickModel(applyAgentPickerEdit(entry, draft, edit), close)
      }
      return
    }
    const other = result.entry
    const base =
      (value?.agent === other.agent ? value : undefined) ??
      draftForEntry?.(other) ??
      agentPickerDraft(other)
    const edited = applyAgentPickerEdit(other, base, edit)
    if (close) {
      const surface = offeredSurface(other, base.surface)
      onPick(other.agent, { ...edited, surface }, other, surface)
      onClose()
    } else {
      onPick(other.agent, edited, other)
      onShowAgent(other.agent, edited)
    }
  }
  // As the agent rows did: the form's setup for the agent in use, else only the agent and how it opens.
  const pickAgent = (picked: AgentPickerEntry, close: boolean) => {
    const held = value?.agent === picked.agent ? value : undefined
    if (held) {
      onPick(picked.agent, held, picked)
    } else {
      const row = picked.rows.find((candidate) =>
        picked.defaultSurface === 'chat'
          ? candidate.kind === 'chat'
          : candidate.kind === 'terminal' || candidate.kind === 'cli'
      )
      onPick(
        picked.agent,
        undefined,
        undefined,
        picked.agent !== agent && row?.kind === 'chat' ? 'chat' : undefined
      )
    }
    ;(close ? onClose : () => onShowAgent(picked.agent))()
  }
  if (!setup.ready) {
    return props.frame(null)
  }
  const currentModel = value?.agent === agent ? value?.choices.model : undefined
  const searchEntries = props.agentDisabledReason
    ? entries.filter((candidate) => !props.agentDisabledReason?.(candidate))
    : entries
  const searchPlaceholder = props.agentDisabledReason
    ? t('components.native-chat.composer.searchModels', 'Search models…')
    : undefined
  return (
    <AgentLaunchSetupPanel
      entry={entry}
      mode="select"
      draft={setup.draft}
      getDraft={setup.getDraft}
      disabled={props.disabled}
      autoFocus={false}
      initialQuery={props.initialQuery}
      searchInputRef={props.searchInputRef}
      searchPlaceholder={searchPlaceholder}
      onSearchQueryChange={props.onSearchQueryChange}
      frame={props.frame}
      searchSlot={props.searchSlot}
      effortSlot={props.effortSlot}
      effortDefault={props.effortDefault}
      density={props.variant === 'switcher' ? 'switcher' : 'model'}
      search={{
        entries: searchEntries,
        current: agent ? { agent, model: currentModel } : undefined,
        onPick: pickSearchResult,
        onPickAgent: pickAgent,
        choices: props.choices,
        searchChoices: [
          ...(props.leadingChoices ?? []),
          ...(props.blankTerminal ? [props.blankTerminal] : [])
        ],
        onMatches: props.onSearchMatches
      }}
      onDraftChange={(draft, edit) => {
        // Same as chats clears the permission through a choice edit, so a changed one counts too.
        if (
          edit === 'permission' ||
          setup.getDraft()?.choices.permissionMode !== draft.choices.permissionMode
        ) {
          permissionPicked.current = true
        }
        setup.change(draft)
        // Effort, speed and a kept permission apply at once to the agent in use; another agent's wait.
        if (current && (edit === 'choice' || edit === 'speed' || edit === 'permission')) {
          commit(false)
        }
      }}
      onPickModel={pickModel}
      // Enter on the current model: where the form decides the surface, it names none.
      onUse={(draft) => commit(true, formSurface ? undefined : draft.surface)}
    >
      {props.selectAgentOnTab || entry.textGeneration ? null : (
        <AgentLaunchOpenIn
          entry={entry}
          surface={openSurface}
          disabled={props.disabled}
          onChoose={(surface) => commit(true, surface)}
        />
      )}
    </AgentLaunchSetupPanel>
  )
}
