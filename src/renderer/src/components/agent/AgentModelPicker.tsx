import { useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react'
import { AgentVariantIcon } from '@/components/agent/icons/AgentVariantIcon'
import { Command, CommandInput, CommandList } from '@/components/ui/command'
import { useTranslate } from '@/i18n/use-translate'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import {
  AgentModelPickerSearchTrailing,
  AgentModelPickerSection,
  type AgentModelPickerRow as Row,
  type AgentModelPickerSectionContent as Section
} from './AgentModelPickerSection'
import { AgentModelPickerSetup, AgentModelPickerSetupDock } from './AgentModelPickerSetup'
import { usePointerHeadedToSetup, useSetupFitsBeside } from './agent-model-setup-beside'
import { offeredSurface } from './AgentLaunchOpenIn'
import { agentLaunchSetupEditable, agentLaunchSetupState } from './agent-launch-setup-state'
import {
  AGENT_SETTINGS_CHOICE,
  choiceMatches,
  setupRowKey,
  type AgentPickerChoice
} from './agent-picker-search-rows'
import { chatUnavailableLabel } from './launch-menu/agent-menu-row-presentation'
import { isTypedCharacterKey } from './use-agent-launch-picker-typed-query'
import { useSetupModelHighlight } from './use-setup-model-highlight'
import type { AgentLaunchPickerDropdownPick } from './AgentLaunchPickerDropdown'
import { applyAgentPickerEdit } from '#shared/agent-launch/picker/agent-launch-picker-edits'
import { searchAgentPickerModelsForgivingly } from '#shared/agent-launch/picker/agent-launch-picker-forgiving-search'
import { listAgentPickerEntries } from '#shared/agent-launch/picker/agent-launch-picker-listing'
import { agentMenuRowTooOld } from '#shared/agent-launch/picker/agent-launch-picker-rows'
import { filterAgentPickerEntries } from '#shared/agent-launch/picker/agent-launch-picker-search'
import {
  agentPickerModelRowKey,
  agentPickerModelRows,
  type AgentPickerModelRow
} from '#shared/agent-launch/picker/agent-launch-picker-top-models'
import {
  agentPickerDraft,
  type AgentPickerDraft,
  type AgentPickerDraftOwner,
  type AgentPickerEntry,
  type AgentPickerSurface
} from '#shared/agent-launch/picker/agent-launch-picker'
import { savedModelLabel } from '#shared/agent-session/options/model-catalog/model-id-label'
import type { AgentDedicatedChoices } from '#shared/agent-launch/choices/agent-launch-choices'

type Agent = AgentPickerEntry['agent']

const NO_CHOICES: readonly AgentPickerChoice[] = []
/** Without the leading agents, other agents' models fill the list to this many. */
const FEWEST_MODELS = 5

// The form holds one agent's setup, so where each of the others last opened is kept here.
const openedIn = new WeakMap<AgentPickerDraftOwner, Map<Agent, AgentPickerSurface>>()

function ownDraft(
  entry: AgentPickerEntry,
  value: AgentPickerDraft | undefined,
  scope: AgentPickerDraftOwner
): AgentPickerDraft {
  return value?.agent === entry.agent
    ? { ...value, surface: offeredSurface(entry, value.surface) }
    : agentPickerDraft(entry, offeredSurface(entry, openedIn.get(scope)?.get(entry.agent)))
}

/** One search over the user's bots and every agent's models; before a query it lists a few of each. */
export function AgentModelPicker({
  entries,
  agent,
  value,
  draftScope,
  disabled,
  initialQuery,
  searchInputRef,
  choices = NO_CHOICES,
  blankTerminal,
  onSelectAgent,
  onPick,
  onClose
}: {
  entries: AgentPickerEntry[]
  agent: Agent | null
  value?: AgentPickerDraft
  draftScope: AgentPickerDraftOwner
  disabled?: boolean
  initialQuery: string
  searchInputRef?: Ref<HTMLInputElement>
  choices?: readonly AgentPickerChoice[]
  blankTerminal?: AgentPickerChoice
  onSelectAgent: (agent: Agent) => void
  onPick: AgentLaunchPickerDropdownPick
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const root = useRef<HTMLDivElement>(null)
  const command = useRef<HTMLDivElement>(null)
  const entered = useRef(false)
  const [query, setQuery] = useState(initialQuery)
  const [searchHeight, setSearchHeight] = useState<number>()
  // A pick hands over to its effort, so the arrows or one click finish the job.
  const [picks, setPicks] = useState(0)
  const [pinned, setPinned] = useState<string>()
  const [allBots, setAllBots] = useState(false)
  const [allModels, setAllModels] = useState(false)
  const [moved, setMoved] = useState<string>()
  // A searched row names a level, which editing its setup replaces.
  const [edited, setEdited] = useState<string>()
  const beside = useSetupFitsBeside()
  const setupPanel = useRef<HTMLDivElement>(null)
  const shownRow = useRef<HTMLDivElement>(null)
  const pointer = usePointerHeadedToSetup(setupPanel, shownRow)

  const contactPicked = choices.some((choice) => choice.checked)
  const entry = contactPicked ? undefined : entries.find((candidate) => candidate.agent === agent)
  const draft = useMemo(
    () => entry && ownDraft(entry, value, draftScope),
    [entry, value, draftScope]
  )
  const currentModel = useMemo(
    () => entry && draft && agentLaunchSetupState(entry, draft, disabled, false).currentModel,
    [entry, draft, disabled]
  )
  const currentKey = entry
    ? agentPickerModelRowKey(entry.agent, currentModel)
    : agent === null && !contactPicked
      ? blankTerminal?.id
      : undefined
  const searching = query.trim().length > 0

  const search = (next: string): void => {
    setQuery(next)
    setMoved(undefined)
    setEdited(undefined)
  }
  const take = (next: AgentPickerEntry, picked: AgentPickerDraft): void => {
    const opened = openedIn.get(draftScope) ?? new Map<Agent, AgentPickerSurface>()
    openedIn.set(draftScope, opened.set(next.agent, picked.surface))
    onPick(next.agent, picked, next, picked.surface)
  }
  const pick = (next: AgentPickerEntry, patch?: AgentDedicatedChoices, close = false): void => {
    const base = ownDraft(next, value, draftScope)
    const picked = patch ? applyAgentPickerEdit(next, base, { kind: 'choice', patch }) : base
    onSelectAgent(next.agent)
    take(next, picked)
    if (close || !agentLaunchSetupEditable(next, picked, disabled)) {
      onClose()
      return
    }
    // A row picked from the list stays where it was; a searched one joins its agent's first rows.
    setPinned(searching ? undefined : (pinned ?? currentKey))
    search('')
    setPicks((count) => count + 1)
  }

  const listed = useMemo(() => listAgentPickerEntries(entries, '', [agent]), [entries, agent])
  const agentRow = (row: AgentPickerEntry): Row => ({
    key: agentPickerModelRowKey(row.agent),
    icon: <AgentVariantIcon agent={row.agent} size={16} className="size-4 shrink-0" />,
    label: row.label,
    detail: row.rows.some(agentMenuRowTooOld)
      ? chatUnavailableLabel('too-old', t)
      : row.catalogRead === 'pending'
        ? t('agentPicker.catalogLoading', 'Loading models…')
        : undefined,
    disabled: !row.surfaces.length || row.defaultsPending,
    setup: { entry: row },
    onSelect: (close) => pick(row, undefined, close)
  })
  const choiceRow = (choice: AgentPickerChoice, detail?: string): Row => ({
    key: choice.id,
    icon: choice.icon,
    label: choice.label,
    detail,
    current: choice.checked,
    onSelect: choice.onSelect
  })
  const models = useMemo(
    () => agentPickerModelRows(listed, pinned ?? currentKey),
    [listed, pinned, currentKey]
  )
  const homeSections = (): Section[] => {
    const leads = new Set(models.leading.map((row) => row.entry.agent))
    const named = new Map<string, number>()
    for (const { entry: from, model } of [...models.leading, ...models.more]) {
      if (model && leads.has(from.agent)) {
        named.set(model.label, (named.get(model.label) ?? 0) + 1)
      }
    }
    const modelRow = ({ key, entry: from, model }: AgentPickerModelRow): Row =>
      model
        ? {
            ...agentRow(from),
            key,
            label: model.label,
            // Its icon says enough for a leading agent, unless two of them offer one model.
            detail: leads.has(from.agent) && named.get(model.label) === 1 ? undefined : from.label,
            setup: { entry: from, patch: { model: model.id } },
            onSelect: (close) => pick(from, { model: model.id }, close)
          }
        : agentRow(from)
    const contacts = choices.filter((choice) => choice.id !== AGENT_SETTINGS_CHOICE)
    const contactsShown = contacts.filter((choice) => allBots || !choice.searchOnly)
    const every = [...models.leading, ...models.others, ...models.more]
    const kept = pinned ?? currentKey
    const modelsShown = allModels
      ? every
      : [
          ...models.leading,
          ...models.others.filter(
            ({ key, entry: from }, index) =>
              key === kept || from.agent === agent || index < FEWEST_MODELS - models.leading.length
          )
        ]
    const unlisted: Row[] =
      entry && currentKey && currentModel && !every.some((row) => row.key === currentKey)
        ? [
            {
              ...agentRow(entry),
              key: currentKey,
              label: savedModelLabel(entry.agent, currentModel),
              detail: entry.label,
              onSelect: (close) => pick(entry, { model: currentModel }, close)
            }
          ]
        : []
    return [
      ...(contacts.length
        ? [
            {
              key: 'bots',
              title: t('agentPicker.bots', 'Bots'),
              rows: contactsShown.map((choice) => choiceRow(choice)),
              more: contacts.length - contactsShown.length,
              onMore: () => setAllBots(true)
            }
          ]
        : []),
      {
        key: 'models',
        title: t('agentPicker.models', 'Models'),
        rows: [...modelsShown.map(modelRow), ...unlisted],
        more: every.length - modelsShown.length,
        onMore: () => setAllModels(true)
      },
      ...(blankTerminal ? [{ key: 'blank', rows: [choiceRow(blankTerminal)] }] : [])
    ]
  }
  const searchRows = (): Row[] => {
    const setups = searchAgentPickerModelsForgivingly(entries, query)
    const withModels = new Set(setups.map((setup) => setup.entry.agent))
    return [
      ...filterAgentPickerEntries(entries, query)
        .filter(
          (found) =>
            !withModels.has(found.agent) &&
            (found.surfaces.length > 0 || found.rows.some(agentMenuRowTooOld))
        )
        .map(agentRow),
      ...setups.map((setup): Row => {
        const level = setup.model.efforts.find(
          (effort) => effort.value === setup.choices.options?.effort
        )?.label
        return {
          ...agentRow(setup.entry),
          key: setupRowKey(setup),
          label: setup.model.label,
          detail: [setup.entry.label, level].filter(Boolean).join(' · '),
          current:
            !level && agentPickerModelRowKey(setup.entry.agent, setup.model.id) === currentKey,
          setup: { entry: setup.entry, patch: setup.choices },
          onSelect: (close) => pick(setup.entry, setup.choices, close)
        }
      }),
      ...choices
        .filter((choice) =>
          choiceMatches(
            { ...choice, label: [choice.label, choice.searchDetail].filter(Boolean).join(' ') },
            query
          )
        )
        .map((choice) => choiceRow(choice, choice.searchDetail)),
      ...(blankTerminal && choiceMatches(blankTerminal, query) ? [choiceRow(blankTerminal)] : [])
    ]
  }
  const sections = searching ? [{ key: 'found', rows: searchRows() }] : homeSections()
  const rows = sections.flatMap((section) => section.rows)
  const currentRow = searching ? undefined : rows.find((row) => row.key === currentKey)
  // Under the list, the setup is reached across other rows, so it stays the picked model's.
  const shown = beside
    ? (rows.find((row) => row.key === moved) ??
      (searching ? rows.find((row) => !row.disabled) : currentRow))
    : currentRow
  const shownEntry = shown?.disabled ? undefined : shown?.setup?.entry
  const shownPatch =
    shown?.setup?.patch && shown.key !== currentKey && shown.key !== edited
      ? JSON.stringify(shown.setup.patch)
      : undefined
  const shownDraft = useMemo(() => {
    if (!shownEntry) {
      return undefined
    }
    const base = ownDraft(shownEntry, value, draftScope)
    return shownPatch
      ? applyAgentPickerEdit(shownEntry, base, { kind: 'choice', patch: JSON.parse(shownPatch) })
      : base
  }, [shownEntry, shownPatch, value, draftScope])
  const editShown = (next: AgentPickerDraft): void => {
    if (shown && shownEntry) {
      onSelectAgent(shownEntry.agent)
      take(shownEntry, next)
      setPinned(searching ? undefined : (pinned ?? currentKey))
      setMoved(shown.key)
      setEdited(shown.key)
    }
  }
  const settings = choices.find((choice) => choice.id === AGENT_SETTINGS_CHOICE)
  const highlight = useSetupModelHighlight(
    command,
    searching ? undefined : currentKey,
    query.trim(),
    rows.length,
    searching,
    setMoved
  )
  const focusSearch = (): void =>
    root.current?.querySelector<HTMLElement>('[cmdk-input]')?.focus({ preventScroll: true })
  useLayoutEffect(() => {
    if (picks) {
      const level =
        setupPanel.current?.querySelector<HTMLElement>('[role="slider"]') ??
        root.current?.querySelector<HTMLElement>('[cmdk-input]')
      level?.focus({ preventScroll: true })
    }
  }, [picks])

  const setup =
    shownEntry && shownDraft && shownEntry.surfaces.length > 0 ? (
      <div ref={setupPanel}>
        <AgentModelPickerSetup
          immediate={shown?.key === currentKey || shown?.key === edited}
          entry={shownEntry}
          draft={shownDraft}
          disabled={disabled}
          onEdit={(edit) => editShown(applyAgentPickerEdit(shownEntry, shownDraft, edit))}
          onSurface={(surface) => editShown({ ...shownDraft, surface })}
          onDone={onClose}
        />
      </div>
    ) : null
  const offersBots = choices.some((choice) => choice.id !== AGENT_SETTINGS_CHOICE)
  const selectRow = (row: Row, current: boolean, close: boolean): void => {
    const selected = current && (!contactPicked || row.current)
    if ((close || !searching) && selected && !row.setup?.patch?.options) {
      onClose()
    } else {
      row.onSelect(close)
    }
  }

  return (
    <div
      ref={root}
      data-agent-launch-picker="true"
      data-agent-launch-setup=""
      className="flex min-h-0 flex-col"
      style={searching ? { minHeight: searchHeight } : undefined}
      onKeyDown={(event) => {
        highlight.endKey()
        // The menu around this has its own typeahead, arrows and Tab.
        event.stopPropagation()
        if (isImeOwnedKeyboardEvent(event)) {
          return
        }
        if (event.key === 'Enter' && entered.current) {
          entered.current = false
          event.preventDefault()
          const fallback = shown && !shown.disabled ? shown : rows.find((row) => !row.disabled)
          if (fallback) {
            selectRow(fallback, fallback.current ?? fallback.key === currentKey, true)
          } else if (!searching) {
            onClose()
          }
          return
        }
        if (event.key === 'Escape' && query) {
          search('')
          focusSearch()
        } else if (
          searching &&
          (event.key === 'ArrowDown' ||
            event.key === 'ArrowUp' ||
            event.key === 'Home' ||
            event.key === 'End' ||
            (event.ctrlKey && 'jknp'.includes(event.key)))
        ) {
          queueMicrotask(() => {
            const selected = command.current
              ?.querySelector('[cmdk-item][aria-selected="true"]')
              ?.getAttribute('data-value')
            if (selected) {
              setMoved(selected)
            }
          })
        } else if (
          !(event.target instanceof HTMLInputElement) &&
          ((isTypedCharacterKey(event) && /\S/.test(event.key)) ||
            // The slider's own arrows are already handled.
            (event.key === 'ArrowUp' && !event.defaultPrevented))
        ) {
          focusSearch()
        }
      }}
    >
      <Command
        ref={command}
        surface="inline"
        shouldFilter={false}
        className="h-auto min-h-0 flex-auto"
        {...highlight.command}
        onPointerMoveCapture={(event) => {
          if (beside && pointer.headed(event)) {
            event.stopPropagation()
            return
          }
          highlight.command.onPointerMoveCapture()
          const hovered =
            event.target instanceof Element
              ? event.target
                  .closest('[cmdk-item]:not([data-disabled="true"])')
                  ?.getAttribute('data-value')
              : null
          if (hovered && hovered !== moved) {
            setMoved(hovered)
          }
        }}
        // The row stays lit while its setup is in use.
        onPointerLeave={beside ? pointer.stop : highlight.command.onPointerLeave}
        onPointerDownCapture={() => {
          entered.current = false
        }}
        onKeyDownCapture={(event) => {
          entered.current =
            event.key === 'Enter' &&
            !(event.target instanceof HTMLButtonElement) &&
            !isImeOwnedKeyboardEvent(event)
        }}
        onKeyDown={highlight.onKeyDown}
      >
        <CommandInput
          ref={searchInputRef}
          variant="switcher"
          value={query}
          onValueChange={(next) => {
            // Fewer results must not shrink a menu that opens upwards out from under the search field.
            if (next.trim() && !searching) {
              const opensUp =
                root.current?.closest('[data-side]')?.getAttribute('data-side') === 'top'
              setSearchHeight(opensUp ? root.current?.offsetHeight : undefined)
            }
            search(next)
          }}
          placeholder={
            offersBots
              ? t('agentPicker.searchBotsAndModels', 'Search bots and models')
              : t('agentPicker.searchModels', 'Search models')
          }
          aria-label={
            offersBots
              ? t('agentPicker.searchBotsAndModels', 'Search bots and models')
              : t('agentPicker.searchAllModelsAndAgents', 'Search all models and agents')
          }
          trailing={
            <AgentModelPickerSearchTrailing
              query={query}
              settings={settings}
              onClear={() => search('')}
            />
          }
        />
        <CommandList className="max-h-none min-h-0 flex-auto scroll-py-1">
          {rows.length ? (
            sections.map((section) => (
              <AgentModelPickerSection
                key={section.key}
                section={section}
                currentKey={currentKey}
                shown={shown}
                shownRef={shownRow}
                disabled={disabled}
                onMore={focusSearch}
                onSelect={(row, current) => {
                  const close = entered.current
                  entered.current = false
                  selectRow(row, current, close)
                }}
              />
            ))
          ) : (
            <p className="px-3 py-2 text-[13px] break-words text-muted-foreground">
              {t('agentPicker.nothingMatches', 'Nothing matches “{{query}}”', {
                query: query.trim()
              })}
            </p>
          )}
        </CommandList>
      </Command>
      <AgentModelPickerSetupDock
        beside={beside}
        rootRef={root}
        anchorRef={shownRow}
        anchorKey={shown ? `${searching ? 's' : 'h'}:${shown.key}` : undefined}
        label={shown?.label}
        hasQuery={Boolean(query)}
        onClose={onClose}
      >
        {setup}
      </AgentModelPickerSetupDock>
    </div>
  )
}
