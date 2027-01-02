import { isCommandInputCaretKey } from '@/lib/keyboard/command-input-caret-keys'
import type { StepEffort } from '#shared/native-chat/input/session-options/native-chat-effort-levels'
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type Ref } from 'react'
import { Command, CommandInput, CommandList } from '@/components/ui/command'
import { useTranslate } from '@/i18n/use-translate'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import {
  modelJumpTarget,
  AgentModelPickerSearchTrailing,
  AgentModelPickerSection,
  AgentModelPickerSkeleton,
  type AgentModelPickerSectionContent as Section,
  type AgentModelPickerRow as Row
} from './AgentModelPickerSection'
import { agentModelCard, agentModelCardRow } from './model-picker/AgentModelPickerCard'
import { AgentModelPickerRail } from './model-picker/AgentModelPickerRail'
import { AgentModelPickerSetupDock } from './model-picker/AgentModelPickerSetupDock'
import { AgentPickerRowIcon } from './model-picker/AgentPickerRowIcon'
import {
  usePointerHeadedToSetup,
  useSetupFitsBeside
} from './model-picker/agent-model-setup-beside'
import { agentPickBlocked } from './launch-setup/AgentLaunchOpenIn'
import { ownDraft, rememberDraft } from './model-picker/agent-model-own-draft'
import { agentModelHomeSections, type AgentModelIdentity } from './agent-model-home-sections'
import {
  customChatSections,
  splitCustomChatChoices
} from './model-picker/agent-model-custom-chat-sections'
import { agentModelSearchSections } from './model-picker/agent-model-search-rows'
import { agentStartDetail } from './agent-model-start-detail'
import { agentLaunchSetupState } from './agent-launch-setup-state'
import { AGENT_SETTINGS_CHOICE, type AgentPickerChoice } from './agent-picker-search-rows'
import {
  tabThroughModelPicker,
  useDismissModelPickerOutside
} from './model-picker/agent-model-picker-focus'
import { useAgentModelListScroll } from './model-picker/use-agent-model-list-scroll'
import type { AgentModelJump } from './use-agent-model-rail'
import { handleModelPickerKey, ownsModelPickerKey } from './model-picker/agent-model-picker-keys'
import { movesHighlight, usePickerHighlight } from './use-picker-highlight'
import { useGroupedAgents } from './model-picker/use-picker-grouped-agents'
import { agentPickerRowDraft, usePickerRowDraft } from './model-picker/use-picker-row-draft'
import type { AgentLaunchPickerDropdownPick } from './AgentLaunchPickerDropdown'
import {
  agentPickerListsModels,
  agentPickerModelRowKey,
  orderAgentPickerGroups
} from '#shared/agent-launch/picker/agent-launch-picker-groups'
import { listAgentPickerEntries } from '#shared/agent-launch/picker/agent-launch-picker-listing'
import {
  agentPickerDraft,
  agentPickerEffectiveChoices,
  type AgentPickerDraft,
  type AgentPickerDraftOwner,
  type AgentPickerEntry
} from '#shared/agent-launch/picker/agent-launch-picker'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { AgentDedicatedChoices } from '#shared/agent-launch/choices/agent-launch-choices'

const NO_CHOICES: readonly AgentPickerChoice[] = []
/** Long enough to cross the gap between the list and the setup card. */
const LEAVE_MS = 200

/** One search over the user's bots and every agent's models, grouped by agent. */
export function AgentModelPicker({
  entries,
  agent,
  value,
  draftScope,
  disabled,
  loading = false,
  initialQuery,
  searchInputRef,
  choices = NO_CHOICES,
  blankTerminal,
  onSelectAgent,
  onPick,
  onClose
}: {
  entries: AgentPickerEntry[]
  agent: TuiAgent | null
  value?: AgentPickerDraft
  draftScope: AgentPickerDraftOwner
  disabled?: boolean
  /** The host has yet to say which agents it has. */
  loading?: boolean
  initialQuery: string
  searchInputRef?: Ref<HTMLInputElement>
  choices?: readonly AgentPickerChoice[]
  blankTerminal?: AgentPickerChoice
  onSelectAgent: (agent: TuiAgent) => void
  onPick: AgentLaunchPickerDropdownPick
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  useDismissModelPickerOutside(onClose)
  const root = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState(initialQuery)
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  const [keptFrom, setKeptFrom] = useState<AgentModelIdentity>()
  // A searched row names a level, which editing its setup replaces.
  const [edited, setEdited] = useState<string>()
  const beside = useSetupFitsBeside()
  const [keyboardNavigation, setKeyboardNavigation] = useState(false)
  const stepEffort = useRef<StepEffort>(null)
  const setupPanel = useRef<HTMLDivElement>(null)
  const shownRow = useRef<HTMLDivElement>(null)
  const leaving = useRef<ReturnType<typeof setTimeout>>(undefined)
  const pointer = usePointerHeadedToSetup(setupPanel, shownRow)
  useEffect(() => () => clearTimeout(leaving.current), [])
  const searching = query.trim().length > 0

  const contactPicked = choices.find((choice) => choice.checked)
  const entry = contactPicked ? undefined : entries.find((candidate) => candidate.agent === agent)
  const draft = useMemo(
    () => entry && ownDraft(entry, value, draftScope),
    [entry, value, draftScope]
  )
  const currentModel = useMemo(
    () => entry && draft && agentLaunchSetupState(entry, draft, disabled, false).currentModel,
    [entry, draft, disabled]
  )
  const current: AgentModelIdentity | undefined = entry && {
    agent: entry.agent,
    model: currentModel
  }
  const currentKey = entry
    ? agentPickerModelRowKey(entry.agent, currentModel)
    : (contactPicked?.id ?? (agent === null ? blankTerminal?.id : undefined))

  const listed = useMemo(
    () => orderAgentPickerGroups(listAgentPickerEntries(entries, '', [agent])),
    [entries, agent]
  )
  const startModels = useMemo(
    () =>
      new Map(
        listed.filter(agentPickerListsModels).map((row) => {
          const { surface } = ownDraft(row, value, draftScope)
          const unpicked = agentPickerDraft(row, surface)
          return [row.agent, agentLaunchSetupState(row, unpicked, disabled, false).currentModel]
        })
      ),
    [listed, value, draftScope, disabled]
  )
  const groups = useGroupedAgents(listed, agent, loading, startModels)
  const grouped = groups?.grouped

  const take = (next: AgentPickerEntry, picked: AgentPickerDraft): void => {
    if (disabled) {
      return
    }
    onSelectAgent(next.agent)
    if (entry && draft) {
      rememberDraft(draftScope, entry, draft)
    }
    rememberDraft(draftScope, next, picked)
    onPick(next.agent, picked, next, picked.surface)
  }
  const pick = (next: AgentPickerEntry, patch?: AgentDedicatedChoices | null): void => {
    take(next, agentPickerRowDraft(next, patch, value, draftScope))
    // A row picked from the list stays where it was; a searched one joins its agent's first rows.
    setKeptFrom((from) => (searching ? undefined : (from ?? current)))
    setEdited(undefined)
  }
  const agentRow = (row: AgentPickerEntry): Row => ({
    key: agentPickerModelRowKey(row.agent),
    icon: <AgentPickerRowIcon entry={row} />,
    label: row.label,
    detail: agentStartDetail(row, t),
    disabled: agentPickBlocked(row, ownDraft(row, value, draftScope).surface),
    setup: { entry: row },
    current: row.agent === entry?.agent,
    onSelect: () => pick(row)
  })
  const choiceRow = (choice: AgentPickerChoice, detail?: string): Row => ({
    key: choice.id,
    icon: choice.icon,
    label: choice.label,
    detail,
    bot: choice.bot,
    current: choice.checked ?? choice.id === currentKey,
    onSelect: choice.onSelect
  })
  const toggle = (group: string, firstNew?: string): void => {
    const next = new Set(expanded)
    if (!next.delete(group)) {
      next.add(group)
    } else {
      // The picked row must stay listed once its group folds.
      setKeptFrom(undefined)
    }
    setExpanded(next)
    highlight.move(firstNew)
  }
  const { customChoices, plainChoices } = useMemo(() => splitCustomChatChoices(choices), [choices])
  const baseSections = searching
    ? agentModelSearchSections({
        entries,
        query,
        currentKey,
        currentEffort: entry && draft && agentPickerEffectiveChoices(entry, draft).options?.effort,
        edited,
        choices: plainChoices,
        blankTerminal,
        agentRow,
        choiceRow,
        pick,
        t
      })
    : groups
      ? agentModelHomeSections({
          entries: listed,
          grouped: groups.grouped,
          pendingGroups: groups.pendingGroups,
          current,
          kept: keptFrom ?? current,
          startModels,
          expanded,
          choices: plainChoices,
          blankTerminal,
          agentRow,
          choiceRow: (choice) => choiceRow(choice),
          onToggle: toggle,
          onPick: (next, model) => pick(next, model === undefined ? null : { model }),
          t
        })
      : []
  const sections = customChatSections({
    baseSections,
    openedOn: groups?.openedOn,
    // Shown before the groups settle, they would drop once those land above them.
    customChoices: searching || groups ? customChoices : [],
    search: query,
    expanded,
    onToggle: toggle,
    onClose,
    t
  })
  const rows = sections.flatMap((section) => section.rows)
  const highlight = usePickerHighlight(
    rows.flatMap((row) => (row.disabled ? [] : [row.key])),
    rows.find((row) => row.current)?.key,
    query.trim(),
    (key) => rows.some((row) => row.key === key && row.toggles && !row.setup)
  )
  const [cardSide, setCardSide] = useState<'left' | 'right'>('right')
  const shown = agentModelCardRow(rows, highlight, beside || keyboardNavigation)
  const shownEntry = shown?.disabled ? undefined : shown?.setup?.entry
  const shownPatch =
    shown?.setup?.patch !== undefined && !shown.current && shown.key !== edited
      ? JSON.stringify(shown.setup.patch)
      : undefined
  const shownDraft = usePickerRowDraft(shownEntry, shownPatch, value, draftScope)
  const editShown = (next: AgentPickerDraft): void => {
    if (shown && shownEntry) {
      take(shownEntry, next)
      setKeptFrom((from) => (searching ? undefined : (from ?? current)))
      setEdited(shown.key)
      highlight.move(shown.key)
    }
  }
  // The lit row waits for a pointer on its way to the card, then gives way to the picked one.
  const leave = (): void => {
    clearTimeout(leaving.current)
    leaving.current = setTimeout(() => highlight.move(undefined), LEAVE_MS)
  }
  const search = (next: string): void => {
    setKeyboardNavigation(false)
    setQuery(next)
    setEdited(undefined)
    scroll.restart()
  }
  const isOurs = (target: EventTarget): boolean =>
    ownsModelPickerKey(target, root.current, setupPanel.current)
  const focusSearch = (): void =>
    root.current?.querySelector<HTMLElement>('[cmdk-input]')?.focus({ preventScroll: true })
  const scroll = useAgentModelListScroll(
    list,
    searching,
    JSON.stringify([query, Boolean(grouped), currentKey, rows.length]),
    pointer.stop
  )

  const select = (row: Row, close: boolean): void => {
    if (row.toggles) {
      row.onSelect(close)
      return
    }
    // A tap moves no pointer over the row first.
    highlight.move(row.key)
    if (!row.current) {
      row.onSelect(close)
    }
    // A click leaves the menu open to set the level; clicking the picked row is done with it.
    if (close || row.current) {
      onClose()
    }
  }
  const jumps = sections.flatMap((section) => section.jumps ?? [])
  const jump = useLatestHandler((to: AgentModelJump) => {
    clearTimeout(leaving.current)
    scroll.browse()
    const line = modelJumpTarget(sections, to)
    const key = line?.opened ?? line?.key
    if (to.isRow && line?.toggles === 'closed') {
      line.onSelect(false)
    } else {
      highlight.move(key)
    }
    return key
  })
  const fold = ({ key, onFold }: Section): void => {
    scroll.backToHeading(key)
    onFold?.()
    focusSearch()
  }
  const onEnter = (event: KeyboardEvent): void => {
    if (event.key !== 'Enter' || isImeOwnedKeyboardEvent(event)) {
      return
    }
    // The list picks its lit row on Enter; a button's Enter, or a held one, is not that.
    event.stopPropagation()
    if (event.target instanceof HTMLButtonElement) {
      return
    }
    event.preventDefault()
    if (event.repeat) {
      return
    }
    const row = rows.find((candidate) => candidate.key === highlight.lit)
    if (row && !disabled) {
      select(row, true)
    } else if (!searching) {
      onClose()
    }
  }
  // Before the card's own popover, which would keep Tab inside the card.
  const onKeyDownCapture = (event: KeyboardEvent): void => {
    // Only the user's own scroll lights rows, not one a key causes.
    scroll.rest(null)
    if (movesHighlight(event)) {
      if (event.target instanceof HTMLInputElement) {
        setKeyboardNavigation(!isCommandInputCaretKey(event) && !isImeOwnedKeyboardEvent(event))
      }
      clearTimeout(leaving.current)
      // From "Show fewer", so the next Enter picks the lit row rather than folding.
      if (event.target instanceof HTMLButtonElement && list.current?.contains(event.target)) {
        focusSearch()
      }
    }
    if (event.key !== 'Tab' || isImeOwnedKeyboardEvent(event) || !isOurs(event.target)) {
      return
    }
    // Under the list, the card is already within the root.
    tabThroughModelPicker(event, [root.current, beside ? setupPanel.current : null])
  }
  const onKeyDown = (event: KeyboardEvent): void => {
    highlight.endKey()
    // The menu around this has its own typeahead and arrows.
    event.stopPropagation()
    if (isImeOwnedKeyboardEvent(event) || !isOurs(event.target)) {
      return
    }
    handleModelPickerKey(event, {
      query,
      search,
      focusSearch,
      onClose,
      keyboardNavigation,
      stepEffort: shown?.key === highlight.lit ? stepEffort.current : null,
      onStep: () => clearTimeout(leaving.current)
    })
  }
  const settings = choices.find((choice) => choice.id === AGENT_SETTINGS_CHOICE)
  const searchLabel = plainChoices.some((choice) => choice.id !== AGENT_SETTINGS_CHOICE)
    ? t('agentPicker.searchBotsAndModels', 'Search bots and models')
    : t('agentPicker.searchModels', 'Search models')

  return (
    <div
      ref={root}
      data-agent-launch-picker="true"
      data-agent-launch-setup=""
      className="flex min-h-0 flex-1 flex-col [timeline-scope:--command-list]"
      onKeyDownCapture={onKeyDownCapture}
      onKeyDown={onKeyDown}
    >
      <Command
        surface="inline"
        shouldFilter={false}
        className="h-auto min-h-0 flex-1"
        {...highlight.command}
        onPointerMoveCapture={(event) => {
          clearTimeout(leaving.current)
          scroll.rest(event)
          if (beside && pointer.headed(event)) {
            event.stopPropagation()
            return
          }
          const row = event.target instanceof Element && event.target.closest('[cmdk-item]')
          if (row && row !== shownRow.current && row.getAttribute('aria-disabled') !== 'true') {
            setKeyboardNavigation(false)
            // The card is about to change models, so keys must stop acting on it.
            if (setupPanel.current?.contains(document.activeElement)) {
              focusSearch()
            }
          }
          highlight.command.onPointerMoveCapture()
        }}
        onPointerLeave={() => {
          scroll.rest(null)
          pointer.stop()
          leave()
        }}
        onKeyDownCapture={(event) => {
          if (event.key.startsWith('Arrow') || event.key === 'End') {
            scroll.browse()
          }
          highlight.command.onKeyDownCapture(event)
          onEnter(event)
        }}
      >
        <CommandInput
          ref={searchInputRef}
          variant="switcher"
          iconClassName="ml-0.75"
          value={query}
          onValueChange={search}
          placeholder={searchLabel}
          aria-label={searchLabel}
          trailing={
            <AgentModelPickerSearchTrailing
              query={query}
              settings={settings}
              onClear={() => search('')}
            />
          }
        />
        <CommandList
          ref={list}
          variant="lane"
          className="max-h-none min-h-0 flex-1"
          onPointerMove={scroll.browse}
        >
          {sections.map((section) => (
            <AgentModelPickerSection
              key={section.key}
              section={section}
              shownKey={shown?.key}
              shownRef={shownRow}
              disabled={disabled}
              onSelect={(row) => select(row, false)}
              onFold={fold}
            />
          ))}
          {!searching && !grouped ? (
            <>
              <AgentModelPickerSkeleton />
              <AgentModelPickerSkeleton />
            </>
          ) : null}
          {searching && !rows.length ? (
            <p className="px-3 py-2 text-[13px] break-words text-muted-foreground">
              {t('agentPicker.nothingMatches', 'Nothing matches “{{query}}”', {
                query: query.trim()
              })}
            </p>
          ) : null}
        </CommandList>
        <div className="command-list-fade pointer-events-none z-10 -mt-7 mr-2 h-7 shrink-0 bg-linear-to-t from-popover" />
      </Command>
      <AgentModelPickerSetupDock
        beside={beside}
        rootRef={root}
        anchorRef={shownRow}
        // Rows that load above the shown one move it, so its place counts too.
        anchorKey={
          shown ? `${searching ? 's' : 'h'}:${rows.indexOf(shown)}:${shown.key}` : undefined
        }
        label={shown?.label}
        hasQuery={Boolean(query)}
        onSide={setCardSide}
        onClose={onClose}
      >
        {agentModelCard({
          row: shown,
          titled: beside,
          panelRef: setupPanel,
          stepEffortRef: stepEffort,
          entry: shownEntry,
          draft: shownDraft,
          draftScope,
          edited,
          disabled,
          onEdit: editShown,
          onEnter: () => clearTimeout(leaving.current),
          onLeave: leave,
          onDone: onClose
        })}
      </AgentModelPickerSetupDock>
      {beside ? (
        <AgentModelPickerRail
          listRef={list}
          rootRef={root}
          jumps={jumps}
          cardSide={cardSide}
          hasQuery={Boolean(query)}
          onJump={jump}
          onClose={onClose}
        />
      ) : null}
    </div>
  )
}
