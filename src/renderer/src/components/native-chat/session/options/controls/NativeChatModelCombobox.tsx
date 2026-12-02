import { useMemo, useRef, useState } from 'react'
import { Check } from 'lucide-react'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import { useTranslate } from '@/i18n/use-translate'
import type {
  SessionOptionsCliUpdate,
  SessionOptionSelectChoice
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import { nativeChatSessionChoiceLabel } from '../../../../../../../shared/native-chat/input/session-options/native-chat-session-option-labels'
import {
  nativeChatModelSearchIndex,
  nativeChatModelSearchMatcher,
  nativeChatModelSearchText
} from '../../../../../../../shared/native-chat/input/session-options/native-chat-model-search'
import { nativeChatModelDuplicateNameDetails } from '../../../../../../../shared/native-chat/input/session-options/native-chat-model-duplicate-names'
import { sayNativeChatSessionOptionTranslated as say } from './native-chat-session-option-labels-text'
import { NativeChatSessionOptionWriteGroup } from './NativeChatSessionOptionWriteGroup'
import { AgentPickerLegacyModelsToggle } from '../../../../agent/AgentPickerLegacyModelsToggle'
import { useLegacyModelsExpanded } from '../../../../agent/use-legacy-models-expanded'
import { NativeChatModelNeedsCliUpdateRow } from './NativeChatModelNeedsCliUpdateRow'

type NativeChatModelComboboxProps = {
  choices: readonly SessionOptionSelectChoice[]
  currentValue: string | undefined
  /** Choices stay listed and searchable, but cannot be picked. */
  readOnly: boolean
  readOnlyReason: string | null
  /** A write is in flight; the rows take no pick until it settles, and the search stays usable. */
  busy: boolean
  /** Called for a model other than the current one; the list stays as it is. */
  onSelect: (value: string) => void
  /** The chat host's own CLI, too old for models on Orca's list. */
  cliUpdate?: SessionOptionsCliUpdate
  /** Override search placeholder, e.g. "Search Claude models…" inside the many-harness switcher. */
  placeholder?: string
}

export function NativeChatModelCombobox({
  choices,
  currentValue,
  readOnly,
  readOnlyReason,
  busy,
  onSelect,
  cliUpdate,
  placeholder
}: NativeChatModelComboboxProps): React.JSX.Element {
  const t = useTranslate()
  const searchLabel =
    placeholder ?? t('components.native-chat.composer.searchModels', 'Search models…')
  const search = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [legacyExpanded, toggleLegacy] = useLegacyModelsExpanded(
    choices.some((choice) => choice.value === currentValue && choice.legacy)
  )
  const matcher = useMemo(() => nativeChatModelSearchMatcher(query), [query])
  // A query of only "/" or "-" filters nothing, so it browses rather than revealing search-only rows.
  const searching = matcher !== null
  // Built on a list's first search and reused after; cmdk asks for every row on every keystroke.
  const nameOf = (choice: SessionOptionSelectChoice) => nativeChatSessionChoiceLabel(choice, say)
  // A search can list every choice, so rows that share a name are told apart across the whole list.
  const searchDetails = searching ? nativeChatModelDuplicateNameDetails(choices, nameOf) : null
  const searchTexts = searchDetails
    ? nativeChatModelSearchIndex(choices, (choice) => [
        nameOf(choice),
        searchDetails.get(choice.value) ?? ''
      ])
    : null
  // Why not cmdk's scorer: it matches scattered letters and reorders the host's list.
  const modelChoiceFilter = (value: string, search: string, keywords?: string[]): number => {
    const matches = search === query ? matcher : nativeChatModelSearchMatcher(search)
    if (!matches) {
      return 1
    }
    const text = searchTexts?.get(value) ?? nativeChatModelSearchText([value, ...(keywords ?? [])])
    return matches(text) ? 1 : 0
  }
  // Membership ignores the selection, so picking a model never moves rows in the open list.
  const folded = (choice: SessionOptionSelectChoice) => !searching && Boolean(choice.legacy)
  // The current value stays listed even while a pending pick still carries its hidden flag.
  const listed = choices.filter(
    (choice) => searching || !choice.hidden || choice.value === currentValue
  )
  const legacyChoices = listed.filter(folded)
  // Why: identical names (one model from two OMP providers) would hide which provider a pick uses.
  const details =
    searchDetails ??
    nativeChatModelDuplicateNameDetails(
      listed.filter((choice) => !folded(choice) || legacyExpanded),
      nameOf
    )
  // A model the CLI already lists is pickable, whatever the list says it needs.
  const needsUpdate = cliUpdate
    ? cliUpdate.models.filter((model) => !choices.some((choice) => choice.value === model.id))
    : []
  const renderChoice = (choice: SessionOptionSelectChoice) => {
    const label = nameOf(choice)
    const detail = details.get(choice.value)
    const current = choice.value === currentValue
    return (
      <CommandItem
        key={choice.value}
        value={choice.value}
        keywords={detail ? [label, detail] : [label]}
        selection="palette"
        disabled={readOnly}
        aria-current={current || undefined}
        onSelect={() => {
          if (!current) {
            onSelect(choice.value)
          }
        }}
      >
        <span
          className="flex min-w-0 flex-1 items-baseline gap-2 py-0.5"
          title={detail ? `${label} ${detail}` : undefined}
        >
          <span className="min-w-0 truncate">{label}</span>
          {/* The name gives way first, so long shared names keep their providers apart. */}
          {detail ? (
            <span className="min-w-0 shrink-[0.2] truncate text-xs text-muted-foreground">
              {' '}
              {detail}
            </span>
          ) : null}
        </span>
        {/* Reserve the check slot so selecting a model cannot rewrap its label. */}
        <span className="ml-auto flex size-3.5 shrink-0 items-center justify-center">
          {current ? <Check className="size-3.5 text-muted-foreground" /> : null}
        </span>
      </CommandItem>
    )
  }
  return (
    <Command
      surface="inline"
      density="menu"
      label={searchLabel}
      filter={modelChoiceFilter}
      defaultValue={currentValue}
    >
      <CommandInput ref={search} placeholder={searchLabel} value={query} onValueChange={setQuery} />
      {readOnly && readOnlyReason ? (
        <div className="px-3 py-1.5 text-xs text-muted-foreground">{readOnlyReason}</div>
      ) : null}
      <CommandList
        animateHeight
        className="max-h-[min(233px,60vh)] h-[min(var(--cmdk-list-height),233px,60vh)]"
        // cmdk rows override inherited aria-disabled, so announce pending writes on the list too.
        aria-busy={busy}
        // Keep focus in search; model changes can remove or disable the clicked option.
        onMouseDown={(event) => {
          event.preventDefault()
          search.current?.focus()
        }}
      >
        <CommandEmpty>
          {t('components.native-chat.composer.noModelsMatch', 'No models match your search.')}
        </CommandEmpty>
        <NativeChatSessionOptionWriteGroup busy={busy}>
          <CommandGroup>
            {/* One keyed array, so a row moving between sections keeps its highlight. */}
            {[
              ...(cliUpdate
                ? needsUpdate.map((model) => (
                    <NativeChatModelNeedsCliUpdateRow
                      key={`cli-update:${model.id}`}
                      model={model}
                      update={cliUpdate}
                    />
                  ))
                : []),
              ...listed.filter((choice) => !folded(choice)).map(renderChoice),
              ...(legacyExpanded ? legacyChoices.map(renderChoice) : []),
              <AgentPickerLegacyModelsToggle
                key="legacy-toggle"
                total={legacyChoices.length}
                expanded={legacyExpanded}
                selection="palette"
                onToggle={toggleLegacy}
              />
            ]}
          </CommandGroup>
        </NativeChatSessionOptionWriteGroup>
      </CommandList>
    </Command>
  )
}
