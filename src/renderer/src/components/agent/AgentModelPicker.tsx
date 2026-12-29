import {
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type Ref
} from 'react'
import { Command, CommandInput, CommandList } from '@/components/ui/command'
import { OverlayFocusScope } from '@/components/ui/use-overlay-focus-scope'
import { overlayFocusContains } from '@/lib/overlay-interaction/overlay-focus-ownership'
import { useTranslate } from '@/i18n/use-translate'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import {
  AgentModelPickerSearchTrailing,
  AgentModelPickerSection,
  AgentModelPickerSkeleton,
  type AgentModelPickerRow as Row
} from './AgentModelPickerSection'
import { AgentModelPickerSetup } from './AgentModelPickerSetup'
import { AgentModelPickerSetupDock } from './AgentModelPickerSetupDock'
import { AgentPickerRowIcon } from './AgentPickerRowIcon'
import { usePointerHeadedToSetup, useSetupFitsBeside } from './agent-model-setup-beside'
import { agentPickBlocked } from './AgentLaunchOpenIn'
import { ownDraft, rememberDraft, switchSurface } from './agent-model-own-draft'
import { agentModelHomeSections, type AgentModelIdentity } from './agent-model-home-sections'
import { agentModelSearchSections } from './agent-model-search-rows'
import { agentStartDetail } from './agent-model-start-detail'
import { agentLaunchSetupState } from './agent-launch-setup-state'
import { AGENT_SETTINGS_CHOICE, type AgentPickerChoice } from './agent-picker-search-rows'
import { isTypedCharacterKey } from './use-agent-launch-picker-typed-query'
import { movesHighlight, usePickerHighlight } from './use-picker-highlight'
import { agentPickerRowDraft, usePickerRowDraft } from './use-picker-row-draft'
import type { AgentLaunchPickerDropdownPick } from './AgentLaunchPickerDropdown'
import { applyAgentPickerEdit } from '#shared/agent-launch/picker/agent-launch-picker-edits'
import {
  agentPickerGroupedAgents,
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
const TAB_STOPS = 'input, button, [role="slider"]'
/** Saved lists answer within this; past it the list shows with what is known. */
const SETTLE_MS = 400
/** Long enough to cross the gap between the list and the setup card. */
const LEAVE_MS = 200

const unanswered = ({ catalog, catalogRead }: AgentPickerEntry): boolean =>
  (catalogRead === undefined || catalogRead === 'pending') &&
  catalog.origin === 'unknown' &&
  !catalog.unavailable &&
  !catalog.listingInProgress

/** The agents that get a group, decided once the first answers are in; undefined until then. */
function useGroupedAgents(
  entries: readonly AgentPickerEntry[],
  agent: TuiAgent | null,
  loading: boolean
): ReadonlySet<TuiAgent> | undefined {
  const [grouped, setGrouped] = useState<ReadonlySet<TuiAgent>>()
  const [waited, setWaited] = useState(false)
  useEffect(() => {
    if (loading) {
      return
    }
    const timer = setTimeout(() => setWaited(true), SETTLE_MS)
    return () => clearTimeout(timer)
  }, [loading])
  if (!grouped && !loading && (waited || !entries.some(unanswered))) {
    setGrouped(agentPickerGroupedAgents(entries, agent))
  }
  return grouped
}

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
  const menu = useContext(OverlayFocusScope)
  useEffect(() => {
    // A control can stop pointerdown before Radix sees it. The portaled setup belongs to this menu.
    const dismissOutside = ({ target }: PointerEvent): void => {
      const content = menu?.current
      if (
        content?.dataset.state === 'open' &&
        content.style.pointerEvents !== 'none' &&
        target instanceof Element &&
        target.closest('[data-agent-launch-picker-trigger]')?.getAttribute('aria-controls') !==
          content.id &&
        !overlayFocusContains(content, target)
      ) {
        onClose()
      }
    }
    document.addEventListener('pointerdown', dismissOutside, true)
    return () => document.removeEventListener('pointerdown', dismissOutside, true)
  }, [menu, onClose])
  const root = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const browsed = useRef(false)
  const [query, setQuery] = useState(initialQuery)
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  const [keptFrom, setKeptFrom] = useState<AgentModelIdentity>()
  // A searched row names a level, which editing its setup replaces.
  const [edited, setEdited] = useState<string>()
  const beside = useSetupFitsBeside()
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
  const grouped = useGroupedAgents(listed, agent, loading)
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
  const sections = searching
    ? agentModelSearchSections({
        entries,
        query,
        currentKey,
        currentEffort: entry && draft && agentPickerEffectiveChoices(entry, draft).options?.effort,
        edited,
        choices,
        blankTerminal,
        agentRow,
        choiceRow,
        pick,
        t
      })
    : grouped
      ? agentModelHomeSections({
          entries: listed,
          grouped,
          current,
          kept: keptFrom ?? current,
          startModels,
          expanded,
          choices,
          blankTerminal,
          agentRow,
          choiceRow: (choice) => choiceRow(choice),
          onToggle: toggle,
          onPick: (next, model) => pick(next, model === undefined ? null : { model }),
          t
        })
      : []
  const rows = sections.flatMap((section) => section.rows)
  const highlight = usePickerHighlight(
    rows.flatMap((row) => (row.disabled ? [] : [row.key])),
    rows.find((row) => row.current)?.key,
    query.trim()
  )
  // Under the list, the setup is reached across other rows, so it stays the picked model's.
  const shown = rows.find((row) => (beside ? row.key === highlight.lit : row.current))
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
    setQuery(next)
    setEdited(undefined)
    browsed.current = false
  }
  /** False inside a menu the card opened, whose keys only bubble through here. */
  const isOurs = (target: EventTarget): boolean =>
    target instanceof Node &&
    Boolean(
      root.current?.contains(target) ||
      // A click on the card's text focuses its popover, around the card.
      setupPanel.current?.closest('[data-slot="popover-content"]')?.contains(target)
    )
  const focusSearch = (): void =>
    root.current?.querySelector<HTMLElement>('[cmdk-input]')?.focus({ preventScroll: true })

  // Opens on the picked row and follows it only until the user looks around.
  useLayoutEffect(() => {
    const scroller = list.current
    if (!scroller || browsed.current) {
      return
    }
    const row = searching
      ? null
      : scroller.querySelector<HTMLElement>('[cmdk-item][data-current="true"]')
    if (!row) {
      scroller.scrollTop = 0
      return
    }
    const box = scroller.getBoundingClientRect()
    const at = row.getBoundingClientRect()
    if (at.top < box.top || at.bottom > box.bottom) {
      scroller.scrollTop += at.top - box.top - (box.height - at.height) / 2
    }
  }, [query, searching, grouped, currentKey, rows.length])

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
    if (movesHighlight(event)) {
      clearTimeout(leaving.current)
    }
    if (event.key !== 'Tab' || isImeOwnedKeyboardEvent(event) || !isOurs(event.target)) {
      return
    }
    const stops = [
      ...(root.current?.querySelectorAll<HTMLElement>(TAB_STOPS) ?? []),
      // Beside the list, the card is in a popover of its own.
      ...(beside ? (setupPanel.current?.querySelectorAll<HTMLElement>(TAB_STOPS) ?? []) : [])
    ].filter((stop) => stop.tabIndex >= 0 && !stop.matches(':disabled, [aria-disabled="true"]'))
    const at = event.target instanceof HTMLElement ? stops.indexOf(event.target) : -1
    event.preventDefault()
    event.stopPropagation()
    const next = event.shiftKey ? Math.max(at, 0) - 1 : at + 1
    stops.at(next % stops.length)?.focus({ preventScroll: true })
  }
  const onKeyDown = (event: KeyboardEvent): void => {
    highlight.endKey()
    // The menu around this has its own typeahead and arrows.
    event.stopPropagation()
    if (isImeOwnedKeyboardEvent(event) || !isOurs(event.target)) {
      return
    }
    const { target } = event
    if (event.key === 'Escape' && query) {
      search('')
      focusSearch()
    } else if (target instanceof HTMLElement && target.matches('[role="slider"]')) {
      if (event.key === 'Enter') {
        event.preventDefault()
        onClose()
      } else if (isTypedCharacterKey(event) && /\S/.test(event.key)) {
        event.preventDefault()
        search(query + event.key)
        focusSearch()
      }
    } else if (
      !(target instanceof HTMLInputElement) &&
      isTypedCharacterKey(event) &&
      /\S/.test(event.key)
    ) {
      event.preventDefault()
      search(query + event.key)
      focusSearch()
    }
  }
  const setup =
    shownEntry && shownDraft && shownEntry.surfaces.length > 0 ? (
      <div
        ref={setupPanel}
        onPointerEnter={() => clearTimeout(leaving.current)}
        onPointerLeave={(event) => {
          if (!event.buttons && !setupPanel.current?.contains(document.activeElement)) {
            leave()
          }
        }}
      >
        <AgentModelPickerSetup
          draftScope={draftScope}
          selected={shown?.current || shown?.key === edited}
          entry={shownEntry}
          draft={shownDraft}
          disabled={disabled}
          onEdit={(edit) => editShown(applyAgentPickerEdit(shownEntry, shownDraft, edit))}
          onSurface={(surface) => editShown(switchSurface(shownEntry, shownDraft, surface))}
          onDone={onClose}
        />
      </div>
    ) : null
  const settings = choices.find((choice) => choice.id === AGENT_SETTINGS_CHOICE)
  const searchLabel = choices.some((choice) => choice.id !== AGENT_SETTINGS_CHOICE)
    ? t('agentPicker.searchBotsAndModels', 'Search bots and models')
    : t('agentPicker.searchModels', 'Search models')

  return (
    <div
      ref={root}
      data-agent-launch-picker="true"
      data-agent-launch-setup=""
      className="flex min-h-0 flex-1 flex-col"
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
          if (beside && pointer.headed(event)) {
            event.stopPropagation()
            return
          }
          const row = event.target instanceof Element && event.target.closest('[cmdk-item]')
          // The card is about to change models, so keys must stop acting on it.
          if (
            row &&
            row !== shownRow.current &&
            setupPanel.current?.contains(document.activeElement)
          ) {
            focusSearch()
          }
          highlight.command.onPointerMoveCapture()
        }}
        onPointerLeave={() => {
          pointer.stop()
          leave()
        }}
        onKeyDownCapture={(event) => {
          if (event.key.startsWith('Arrow') || event.key === 'End') {
            browsed.current = true
          }
          highlight.command.onKeyDownCapture(event)
          onEnter(event)
        }}
      >
        <CommandInput
          ref={searchInputRef}
          variant="switcher"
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
          className="max-h-none min-h-0 flex-1 scroll-py-1"
          onWheel={() => {
            browsed.current = true
          }}
          onPointerMove={() => {
            browsed.current = true
          }}
        >
          {sections.map((section) => (
            <AgentModelPickerSection
              key={section.key}
              section={section}
              shownKey={shown?.key}
              shownRef={shownRow}
              disabled={disabled}
              onSelect={(row) => select(row, false)}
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
        onClose={onClose}
      >
        {setup}
      </AgentModelPickerSetupDock>
    </div>
  )
}
