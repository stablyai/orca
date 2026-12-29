import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type Ref
} from 'react'
import { AgentVariantIcon } from '@/components/agent/icons/AgentVariantIcon'
import { Command, CommandInput, CommandList } from '@/components/ui/command'
import { useTranslate } from '@/i18n/use-translate'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import {
  AgentModelPickerSearchTrailing,
  AgentModelPickerSection,
  AgentModelPickerSkeleton,
  type AgentModelPickerRow as Row
} from './AgentModelPickerSection'
import { AgentModelPickerFooter } from './AgentModelPickerFooter'
import { agentPickBlocked } from './AgentLaunchOpenIn'
import { keepOpenedSurface, ownDraft } from './agent-model-own-draft'
import { agentModelHomeSections, type AgentModelIdentity } from './agent-model-home-sections'
import { agentModelSearchSections } from './agent-model-search-rows'
import { agentStartDetail } from './agent-model-start-detail'
import { agentLaunchSetupState } from './agent-launch-setup-state'
import { AGENT_SETTINGS_CHOICE, type AgentPickerChoice } from './agent-picker-search-rows'
import { isTypedCharacterKey } from './use-agent-launch-picker-typed-query'
import { usePickerHighlight } from './use-picker-highlight'
import type { AgentLaunchPickerDropdownPick } from './AgentLaunchPickerDropdown'
import { applyAgentPickerEdit } from '#shared/agent-launch/picker/agent-launch-picker-edits'
import {
  agentPickerGroupedAgents,
  agentPickerModelRowKey,
  orderAgentPickerGroups
} from '#shared/agent-launch/picker/agent-launch-picker-groups'
import { listAgentPickerEntries } from '#shared/agent-launch/picker/agent-launch-picker-listing'
import {
  agentPickerDraft,
  type AgentPickerDraft,
  type AgentPickerDraftOwner,
  type AgentPickerEntry
} from '#shared/agent-launch/picker/agent-launch-picker'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { AgentDedicatedChoices } from '#shared/agent-launch/choices/agent-launch-choices'

const NO_CHOICES: readonly AgentPickerChoice[] = []
/** Saved lists answer within this; past it the list shows with what is known. */
const SETTLE_MS = 400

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
  const root = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const browsed = useRef(false)
  const [query, setQuery] = useState(initialQuery)
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  const [keptFrom, setKeptFrom] = useState<AgentModelIdentity>()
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

  const take = (next: AgentPickerEntry, picked: AgentPickerDraft): void => {
    if (disabled) {
      return
    }
    onSelectAgent(next.agent)
    keepOpenedSurface(draftScope, next.agent, picked.surface)
    onPick(next.agent, picked, next, picked.surface)
  }
  const pick = (next: AgentPickerEntry, patch?: AgentDedicatedChoices): void => {
    const base = ownDraft(next, value, draftScope)
    // Without a model the agent picks its own, so nothing of an earlier pick may stay.
    take(
      next,
      patch
        ? applyAgentPickerEdit(next, base, { kind: 'choice', patch })
        : agentPickerDraft(next, base.surface)
    )
    if (!searching) {
      setKeptFrom((from) => from ?? current)
    }
  }
  const agentRow = (row: AgentPickerEntry): Row => ({
    key: agentPickerModelRowKey(row.agent),
    icon: <AgentVariantIcon agent={row.agent} size={16} className="size-4 shrink-0" />,
    label: row.label,
    detail: agentStartDetail(row, t),
    disabled: agentPickBlocked(row, ownDraft(row, value, draftScope).surface),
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
        currentEffort: draft?.choices.options?.effort,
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
          expanded,
          choices,
          blankTerminal,
          agentRow,
          choiceRow: (choice) => choiceRow(choice),
          onToggle: toggle,
          onPick: (next, model) => pick(next, model === undefined ? undefined : { model }),
          t
        })
      : []
  const rows = sections.flatMap((section) => section.rows)
  const highlight = usePickerHighlight(
    rows.flatMap((row) => (row.disabled ? [] : [row.key])),
    currentKey,
    query.trim()
  )
  const search = (next: string): void => {
    setQuery(next)
    browsed.current = false
  }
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
    if (!row.current) {
      row.onSelect(close)
    }
    // A click leaves the menu open to set the level; clicking the picked row is done with it.
    if (close || row.current) {
      onClose()
    }
  }
  const onEnter = (event: KeyboardEvent): void => {
    if (event.key !== 'Enter' || isImeOwnedKeyboardEvent(event) || event.repeat) {
      return
    }
    if (event.target instanceof HTMLButtonElement) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    const row = rows.find((candidate) => candidate.key === highlight.lit)
    if (row && !disabled) {
      select(row, true)
    } else if (!searching) {
      onClose()
    }
  }
  const onKeyDown = (event: KeyboardEvent): void => {
    highlight.endKey()
    // The menu around this has its own typeahead, arrows and Tab.
    event.stopPropagation()
    if (isImeOwnedKeyboardEvent(event)) {
      return
    }
    const { target } = event
    if (event.key === 'Tab') {
      const stops = [
        ...(root.current?.querySelectorAll<HTMLElement>(
          'input, button, [role="slider"], [tabindex="0"]'
        ) ?? [])
      ].filter((stop) => stop.tabIndex >= 0 && !stop.matches(':disabled, [aria-disabled="true"]'))
      const end = event.shiftKey ? stops[0] : stops.at(-1)
      if (target === end) {
        event.preventDefault()
        ;(event.shiftKey ? stops.at(-1) : stops[0])?.focus({ preventScroll: true })
      }
    } else if (event.key === 'Escape' && query) {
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
      onKeyDown={onKeyDown}
    >
      <Command
        surface="inline"
        shouldFilter={false}
        className="h-auto min-h-0 flex-1"
        {...highlight.command}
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
          className="max-h-none min-h-0 flex-1 scroll-py-1 py-1"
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
      {entry && draft && entry.surfaces.length > 0 ? (
        <AgentModelPickerFooter
          entry={entry}
          draft={draft}
          disabled={disabled}
          onEdit={(edit) => take(entry, applyAgentPickerEdit(entry, draft, edit))}
          onSurface={(surface) => take(entry, { ...draft, surface })}
        />
      ) : null}
    </div>
  )
}
