import { useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react'
import { Check, Settings, X } from 'lucide-react'
import { AgentVariantIcon } from '@/components/agent/icons/AgentVariantIcon'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import { useTranslate } from '@/i18n/use-translate'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { AgentModelPickerFooter } from './AgentModelPickerFooter'
import { offeredSurface } from './AgentLaunchOpenIn'
import { agentLaunchSetupState } from './agent-launch-setup-state'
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
import type { AgentDedicatedChoices } from '#shared/agent-launch/choices/agent-launch-choices'

type Agent = AgentPickerEntry['agent']

const NO_CHOICES: readonly AgentPickerChoice[] = []

// The form holds one agent's setup, so where each of the others last opened is kept here.
const openedIn = new WeakMap<AgentPickerDraftOwner, Map<Agent, AgentPickerSurface>>()

type Row = {
  key: string
  icon: ReactNode
  label: string
  detail?: string
  current?: boolean
  disabled?: boolean
  onSelect: () => void
}

function ownDraft(
  entry: AgentPickerEntry,
  value: AgentPickerDraft | undefined,
  scope: AgentPickerDraftOwner
): AgentPickerDraft {
  return value?.agent === entry.agent
    ? { ...value, surface: offeredSurface(entry, value.surface) }
    : agentPickerDraft(entry, offeredSurface(entry, openedIn.get(scope)?.get(entry.agent)))
}

/** Every agent's models and the user's bots as one searchable list, over the checked one's setup. */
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
    // Fewer results must not shrink a menu that opens upwards out from under the search field.
    if (next.trim() && !searching) {
      const opensUp = root.current?.closest('[data-side]')?.getAttribute('data-side') === 'top'
      setSearchHeight(opensUp ? root.current?.offsetHeight : undefined)
    }
    setQuery(next)
  }
  const take = (next: AgentPickerEntry, picked: AgentPickerDraft): void => {
    const opened = openedIn.get(draftScope) ?? new Map<Agent, AgentPickerSurface>()
    openedIn.set(draftScope, opened.set(next.agent, picked.surface))
    onPick(next.agent, picked, next, picked.surface)
  }
  const pick = (next: AgentPickerEntry, patch?: AgentDedicatedChoices): void => {
    const base = ownDraft(next, value, draftScope)
    onSelectAgent(next.agent)
    take(next, patch ? applyAgentPickerEdit(next, base, { kind: 'choice', patch }) : base)
    // A row picked from the list stays where it was; a searched one joins its agent's first rows.
    setPinned(searching ? undefined : (pinned ?? currentKey))
    setQuery('')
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
    onSelect: () => pick(row)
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
  const homeRows = (): Row[] => {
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
            onSelect: () => pick(from, { model: model.id })
          }
        : agentRow(from)
    return [
      ...models.leading.map(modelRow),
      ...choices
        .filter((choice) => !choice.searchOnly && choice.id !== AGENT_SETTINGS_CHOICE)
        .map((choice) => choiceRow(choice)),
      ...models.others.map(modelRow),
      ...(blankTerminal ? [choiceRow(blankTerminal)] : []),
      ...models.more.map(modelRow)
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
          onSelect: () => pick(setup.entry, setup.choices)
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
  const rows = searching ? searchRows() : homeRows()
  const settings = choices.find((choice) => choice.id === AGENT_SETTINGS_CHOICE)
  const highlight = useSetupModelHighlight(
    command,
    searching ? undefined : currentKey,
    query.trim(),
    rows.length,
    searching
  )
  const focusSearch = (): void =>
    root.current?.querySelector<HTMLElement>('[cmdk-input]')?.focus({ preventScroll: true })
  useLayoutEffect(() => {
    if (picks) {
      const level =
        root.current?.querySelector<HTMLElement>(
          '[data-agent-model-effort] [aria-checked="true"]'
        ) ?? root.current?.querySelector<HTMLElement>('[cmdk-input]')
      level?.focus({ preventScroll: true })
    }
  }, [picks])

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
        if (event.key === 'Escape' && query) {
          setQuery('')
          focusSearch()
        } else if (
          !(event.target instanceof HTMLInputElement) &&
          ((isTypedCharacterKey(event) && /\S/.test(event.key)) || event.key === 'ArrowUp')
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
        onPointerDownCapture={() => {
          entered.current = false
        }}
        onKeyDownCapture={(event) => {
          entered.current = event.key === 'Enter' && !isImeOwnedKeyboardEvent(event)
        }}
        onKeyDown={highlight.onKeyDown}
      >
        <CommandInput
          ref={searchInputRef}
          variant="switcher"
          value={query}
          onValueChange={search}
          placeholder={t('agentPicker.searchModels', 'Search models')}
          aria-label={t('agentPicker.searchAllModelsAndAgents', 'Search all models and agents')}
          trailing={
            query ? (
              <Button
                type="button"
                variant="ghost-muted"
                size="icon-xs"
                tabIndex={-1}
                className="-mr-1"
                aria-label={t('agentPicker.clearSearch', 'Clear search')}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => setQuery('')}
              >
                <X className="size-3.5" />
              </Button>
            ) : settings ? (
              <Button
                type="button"
                variant="ghost-muted"
                size="icon-xs"
                className="-mr-1"
                aria-label={settings.label}
                title={settings.label}
                onKeyDown={(event) => event.stopPropagation()}
                onClick={settings.onSelect}
              >
                <Settings className="size-3.5" />
              </Button>
            ) : null
          }
        />
        <CommandList className="max-h-none min-h-0 flex-auto scroll-py-1">
          <CommandGroup>
            {rows.length ? (
              rows.map((row) => {
                const current = row.current ?? row.key === currentKey
                return (
                  <CommandItem
                    key={row.key}
                    value={row.key}
                    selection="palette"
                    density="search"
                    disabled={disabled || row.disabled}
                    data-current={current}
                    aria-current={current || undefined}
                    onMouseDown={(event) => event.preventDefault()}
                    onSelect={() => {
                      const close = entered.current && current && !searching
                      entered.current = false
                      if (close) {
                        onClose()
                      } else {
                        row.onSelect()
                      }
                    }}
                  >
                    {row.icon}
                    <span className="min-w-0 flex-1 truncate">{row.label}</span>
                    {row.detail ? (
                      <span className="max-w-1/2 shrink-0 truncate text-xs text-muted-foreground">
                        {row.detail}
                      </span>
                    ) : null}
                    {current ? <Check className="size-3.5 text-muted-foreground" /> : null}
                  </CommandItem>
                )
              })
            ) : (
              <p className="px-2 py-1.5 text-[13px] break-words text-muted-foreground">
                {t('agentPicker.nothingMatches', 'Nothing matches “{{query}}”', {
                  query: query.trim()
                })}
              </p>
            )}
          </CommandGroup>
        </CommandList>
      </Command>
      {entry && draft && entry.surfaces.length > 0 && !searching ? (
        <AgentModelPickerFooter
          entry={entry}
          draft={draft}
          disabled={disabled}
          onEdit={(edit) => take(entry, applyAgentPickerEdit(entry, draft, edit))}
          onSurface={(surface) => take(entry, { ...draft, surface })}
          onDone={onClose}
        />
      ) : null}
    </div>
  )
}
