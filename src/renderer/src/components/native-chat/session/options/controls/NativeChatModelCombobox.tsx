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
import { nativeChatModelDescription } from './native-chat-model-description'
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
import {
  choiceSectionKey,
  choiceSections
} from '../../../../../../../shared/native-chat/input/session-options/native-chat-choice-sections'
import { sayNativeChatSessionOptionTranslated as say } from './native-chat-session-option-labels-text'
import { NativeChatSessionOptionChoiceBody } from './NativeChatSessionOptionChoiceBody'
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
  const searchTexts = searching
    ? nativeChatModelSearchIndex(choices, (choice) => nativeChatSessionChoiceLabel(choice, say))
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
  // A catalog serving one name from several providers names each row's provider as its heading.
  const modelSections = choiceSections(listed.filter((choice) => !folded(choice)))
  const grouped = modelSections.length > 1
  // A model the CLI already lists is pickable, whatever the list says it needs.
  const needsUpdate = cliUpdate
    ? cliUpdate.models.filter((model) => !choices.some((choice) => choice.value === model.id))
    : []
  const updateRows =
    cliUpdate && needsUpdate.length > 0
      ? needsUpdate.map((model) => (
          <NativeChatModelNeedsCliUpdateRow
            key={`cli-update:${model.id}`}
            model={model}
            update={cliUpdate}
          />
        ))
      : []
  const renderChoice = (choice: SessionOptionSelectChoice) => {
    const label = nativeChatSessionChoiceLabel(choice, say)
    const current = choice.value === currentValue
    return (
      <CommandItem
        key={choice.value}
        value={choice.value}
        keywords={[label, choice.description ?? '', choice.group ?? '']}
        selection="palette"
        disabled={readOnly}
        aria-current={current || undefined}
        onSelect={() => {
          if (!current) {
            onSelect(choice.value)
          }
        }}
      >
        <NativeChatSessionOptionChoiceBody
          label={label}
          description={nativeChatModelDescription(choice.value, choice.description, t)}
        />
        {/* cmdk hides its headings from screen readers, so the row carries its provider too. */}
        {grouped && choice.group ? <span className="sr-only">{choice.group}</span> : null}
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
          {grouped ? (
            <>
              {updateRows.length > 0 ? <CommandGroup>{updateRows}</CommandGroup> : null}
              {modelSections.map((section) => (
                <CommandGroup key={choiceSectionKey(section)} heading={section.heading}>
                  {section.choices.map(renderChoice)}
                </CommandGroup>
              ))}
              {/* Rows folded under More models keep their place below the headings. */}
              {legacyChoices.length > 0 ? (
                <CommandGroup>
                  {legacyExpanded ? legacyChoices.map(renderChoice) : []}
                  <AgentPickerLegacyModelsToggle
                    key="legacy-toggle"
                    total={legacyChoices.length}
                    expanded={legacyExpanded}
                    selection="palette"
                    onToggle={toggleLegacy}
                  />
                </CommandGroup>
              ) : null}
            </>
          ) : (
            <CommandGroup>
              {/* One keyed array, so a row moving between sections keeps its highlight. */}
              {[
                ...updateRows,
                ...modelSections[0].choices.map(renderChoice),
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
          )}
        </NativeChatSessionOptionWriteGroup>
      </CommandList>
    </Command>
  )
}
