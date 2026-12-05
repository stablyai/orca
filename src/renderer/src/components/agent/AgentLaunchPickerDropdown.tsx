import { useRef, useState, type ReactNode, type Ref } from 'react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { AgentLaunchSetupPanel } from './AgentLaunchSetupPanel'
import { AgentLaunchSurfaceButtons } from './AgentLaunchSetupFooter'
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
import { agentDefaultsChoice } from './agent-launch-picker-model-rows'
import { useRetiredAgentPickerDrafts } from './AgentLaunchPickerMenu'
import { chatUnavailableLabel, entrySetupLabel } from './launch-menu/agent-menu-row-presentation'
import {
  acceptAgentPickerArguments,
  applyAgentPickerEdit
} from '../../../../shared/agent-launch/picker/agent-launch-picker-edits'
import type { AgentPickerSetup } from '../../../../shared/agent-launch/picker/agent-launch-picker-search'
import {
  agentPickerButtonOrder,
  agentPickerDraft,
  type AgentPickerDraft,
  type AgentPickerDraftOwner,
  type AgentPickerEntry,
  type AgentPickerSurface
} from '../../../../shared/agent-launch/picker/agent-launch-picker'

type Agent = AgentPickerEntry['agent']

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
  /** With selectAgentOnTab: another agent's tab only shows its models (or, with none, a defaults
   *  row), so the form gets the agent with a model pick. */
  browseAgentTabs?: boolean
  initialQuery?: string
  searchInputRef?: Ref<HTMLInputElement>
  defaultAgent?: Agent | 'blank' | null
  onSetDefault?: (agent: Agent) => void
  /** The agent whose pane is showing, so its catalog loads. */
  onPaneChange: (agent: Agent) => void
  onPick: AgentLaunchPickerDropdownPick
  onClose: () => void
  /** Rows under the card that are not agents; `leading` ones go over the agent rail instead. */
  choices?: readonly AgentPickerChoice[]
  /** A tile atop the agent rail, also listed by search; current when the form holds no agent. */
  blankTerminal?: AgentPickerChoice
  /** Visual variant; `switcher` matches the in-chat switcher mock with a fixed whole-row list. */
  variant?: AgentPickerRailVariant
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
  const [paneAgent, setPaneAgent] = useState(agent)
  const railPane = useAgentPickerRailPane()
  // A typed-in query opens on an agent's search instead.
  const [terminalPane, setTerminalPane] = useState(
    () => Boolean(blankTerminal) && agent === null && !props.initialQuery
  )
  // A typed-in query seeds only the first pane; switching agents starts a clean search.
  const [switched, setSwitched] = useState(false)
  const [searching, setSearching] = useState(() => Boolean(props.initialQuery?.trim()))
  const [matchingAgents, setMatchingAgents] = useState<readonly string[]>([])
  const pane =
    entries.find((entry) => entry.agent === paneAgent) ??
    entries.find((entry) => entry.agent === agent) ??
    entries.find((entry) => entry.surfaces.length > 0) ??
    entries[0]
  const showPane = (next: Agent) => {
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
  const rail: AgentPickerAgentRailProps = {
    entries,
    pane: terminalPane ? null : pane.agent,
    blankTerminal,
    defaultAgent: props.defaultAgent,
    onSetDefault: props.onSetDefault,
    matchingAgents: isSwitcher && searching ? matchingAgents : undefined,
    onSelect: (next) => {
      setTerminalPane(false)
      showPane(next)
      if (props.selectAgentOnTab && !props.browseAgentTabs && next !== agent) {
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
      // Why: search and two model rows stay whole in a short window; the menu scrolls instead.
      className="scrollbar-sleek flex min-h-0 flex-col overflow-x-hidden overflow-y-auto [&_[cmdk-list]]:min-h-18 [&_[cmdk-root]]:min-h-28"
      // Room for the rows around the rail: leading and trailing choices, effort, permission, Open as.
      style={
        isSwitcher
          ? undefined
          : {
              height: agentPickerBodyHeight(
                AGENT_PICKER_FOOTER_ROW_HEIGHT *
                  ((hasPermissions ? 2 : 1) + (hasOpenAs ? 1.25 : 0) + (props.choices?.length ?? 0))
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
          onShowAgent={showPane}
          onSearchQueryChange={(query) => setSearching(query.trim().length > 0)}
          onSearchMatches={setMatchingAgents}
          frame={railPane.frame}
          searchSlot={railPane.searchSlot}
        />
      )}
      {props.footer}
    </div>
  )
}

function AgentLaunchPickerPane({
  entry,
  entries,
  agent,
  value,
  draftForEntry,
  draftScope,
  disabled,
  selectAgentOnTab,
  browseAgentTabs,
  initialQuery,
  searchInputRef,
  choices,
  leadingChoices,
  blankTerminal,
  variant,
  onPick,
  onClose,
  onShowAgent,
  onSearchQueryChange,
  onSearchMatches,
  frame,
  searchSlot
}: AgentLaunchPickerDropdownProps & {
  leadingChoices?: readonly AgentPickerChoice[]
  entry: AgentPickerEntry
  /** Shows another agent's pane, for a search pick that keeps the dropdown open. */
  onShowAgent: (agent: Agent) => void
  onSearchQueryChange: (query: string) => void
  onSearchMatches: (agents: readonly string[]) => void
  frame: (search: ReactNode) => ReactNode
  searchSlot: HTMLElement | null
}) {
  const t = useTranslate()
  const selected = value?.agent === entry.agent ? value : undefined
  const source = draftForEntry?.(entry)
  const setup = useAgentPickerSetup({
    entry,
    // Without a form source, the form's own value is what a kept setup must still derive from.
    initial: source ?? selected,
    seed: selected ?? source,
    surface: selected?.surface,
    draftScope,
    mode: 'select',
    open: true
  })
  const current = agent === entry.agent
  // Why: a form that keeps a permission apart from the agent must tell a chosen one from one only shown.
  const permissionPicked = useRef(false)
  // Another agent, only browsed: a pick goes to the form, which may still decline it, so the pane
  // keeps no unsaved choice and checks no row.
  const browsing = Boolean(browseAgentTabs) && !current
  /** Takes the pane's setup (or `from`) into the form; `surface` when the user named where it opens. */
  const commit = (close: boolean, surface?: AgentPickerSurface, from?: AgentPickerDraft) => {
    const draft = from ?? setup.getDraft()
    if (!draft) {
      return
    }
    const accepted = acceptAgentPickerArguments(entry, draft)
    const picked = surface ? { ...accepted, surface } : accepted
    if (!browsing && !setup.accept(picked, !close)) {
      return
    }
    onPick(entry.agent, picked, entry, surface, permissionPicked.current)
    if (close) {
      onClose()
    }
  }
  /** A model pick applies at once; `close` (Enter) also opens it the default way, as the filled button does. */
  const pickModel = (draft: AgentPickerDraft, close: boolean) => {
    if (browsing) {
      commit(close, close ? entry.defaultSurface : undefined, draft)
      return
    }
    setup.change(draft)
    commit(close, close ? entry.defaultSurface : undefined)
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
      onPick(other.agent, { ...edited, surface: other.defaultSurface }, other, other.defaultSurface)
      onClose()
    } else {
      onPick(other.agent, edited, other)
      onShowAgent(other.agent)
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
    return frame(null)
  }
  const currentModel = value?.agent === agent ? value?.choices.model : undefined
  const defaultsChoice = browsing
    ? agentDefaultsChoice(entry, t, () => {
        onPick(entry.agent)
        onClose()
      })
    : undefined
  return (
    <AgentLaunchSetupPanel
      entry={entry}
      mode="select"
      draft={setup.draft}
      getDraft={setup.getDraft}
      disabled={disabled}
      autoFocus={false}
      initialQuery={initialQuery}
      searchInputRef={searchInputRef}
      onSearchQueryChange={onSearchQueryChange}
      frame={frame}
      searchSlot={searchSlot}
      density={variant === 'switcher' ? 'switcher' : 'model'}
      search={{
        entries,
        current: agent ? { agent, model: currentModel } : undefined,
        onPick: pickSearchResult,
        onPickAgent: pickAgent,
        choices: defaultsChoice ? [defaultsChoice, ...(choices ?? [])] : choices,
        searchChoices: [...(leadingChoices ?? []), ...(blankTerminal ? [blankTerminal] : [])],
        onMatches: variant === 'switcher' ? onSearchMatches : undefined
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
      markCurrent={!browsing}
      onUse={(draft) => commit(true, draft.surface)}
    >
      {selectAgentOnTab || entry.textGeneration ? null : (
        <AgentLaunchOpenAs
          entry={entry}
          disabled={disabled}
          onChoose={(surface) => commit(true, surface)}
        />
      )}
    </AgentLaunchSetupPanel>
  )
}

/** Open as chat or terminal: each takes the pane's setup and closes, like the launch buttons. */
function AgentLaunchOpenAs({
  entry,
  disabled,
  onChoose
}: {
  entry: AgentPickerEntry
  disabled?: boolean
  onChoose: (surface: AgentPickerSurface) => void
}) {
  const t = useTranslate()
  const order = agentPickerButtonOrder(entry)
  if (!order.length) {
    return null
  }
  const unavailable = entry.rows.find((row) => row.kind === 'chat-unavailable')
  // Why this place refuses a chat the agent has; a disabled button can't show it on hover.
  const chatRefused =
    !entry.surfaces.includes('chat') && unavailable?.kind === 'chat-unavailable'
      ? chatUnavailableLabel(unavailable.reason, t)
      : undefined
  const reasons: Partial<Record<AgentPickerSurface, string>> = {
    chat: entry.surfaces.includes('chat')
      ? undefined
      : (chatRefused ?? t('agentPicker.noChat', 'No chat for {{agent}}', { agent: entry.label })),
    terminal: entry.surfaces.includes('terminal')
      ? undefined
      : t('agentPicker.noTerminal', 'No terminal for {{agent}}', { agent: entry.label })
  }
  // A surface the agent lacks stays as a disabled button that says why.
  const missing = (['chat', 'terminal'] as const).filter((surface) => !order.includes(surface))
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center">
        <AgentLaunchSurfaceButtons
          entry={entry}
          surfaces={[...missing, ...order]}
          verb="open"
          disabled={disabled}
          unavailable={reasons}
          primary={entry.defaultSurface}
          onSelect={onChoose}
        />
        {entrySetupLabel(entry, t) ? (
          <span className="ml-auto text-xs text-muted-foreground">{entrySetupLabel(entry, t)}</span>
        ) : null}
      </div>
      {chatRefused ? <p className="text-xs text-muted-foreground">{chatRefused}</p> : null}
    </div>
  )
}
