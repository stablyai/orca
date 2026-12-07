import { useMemo, useRef, useState } from 'react'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandList
} from '@/components/ui/command'
import { useTranslate } from '@/i18n/use-translate'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import type {
  SessionOptionsCliUpdate,
  SessionOptionSelectChoice,
  SessionOptionSetScope
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import { nativeChatSessionChoiceLabel } from '../../../../../../../shared/native-chat/input/session-options/native-chat-session-option-labels'
import { nativeChatModelDuplicateNameDetails } from '../../../../../../../shared/native-chat/input/session-options/native-chat-model-duplicate-names'
import {
  nativeChatModelSearchIndex,
  nativeChatModelSearchMatcher,
  nativeChatModelSearchText
} from '../../../../../../../shared/native-chat/input/session-options/native-chat-model-search'
import { sayNativeChatSessionOptionTranslated as say } from './native-chat-session-option-labels-text'
import { NativeChatSessionOptionWriteGroup } from './NativeChatSessionOptionWriteGroup'
import { AgentPickerModelRow } from '../../../../agent/AgentPickerModelRow'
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
  /** Called for a model other than the current one, or to keep a this-chat-only model for new chats. */
  onSelect: (value: string, scope?: SessionOptionSetScope) => void
  /** Alt+Enter and Alt+click pick for this chat only, as `s` does in Claude Code's `/model`. */
  setsThisChatOnly?: boolean
  /** The current model was picked for this chat only; a plain pick of it makes it the new-chat model. */
  modelIsThisChatOnly?: boolean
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
  setsThisChatOnly = false,
  modelIsThisChatOnly = false,
  cliUpdate,
  placeholder
}: NativeChatModelComboboxProps): React.JSX.Element {
  const t = useTranslate()
  // cmdk's onSelect carries no event, so the Alt state of the key or click that picks is kept here.
  const altHeld = useRef(false)
  const noteAlt = (event: { altKey: boolean }) => {
    altHeld.current = event.altKey
  }
  const takeAltHeld = (): boolean => {
    const held = altHeld.current
    altHeld.current = false
    return held
  }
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
  // A model the CLI already lists is pickable, whatever the list says it needs.
  const needsUpdate = cliUpdate
    ? cliUpdate.models.filter((model) => !choices.some((choice) => choice.value === model.id))
    : []
  const duplicateDetails = nativeChatModelDuplicateNameDetails(listed, (choice) =>
    nativeChatSessionChoiceLabel(choice, say)
  )
  const platform = getShortcutPlatform()
  // Linux window managers commonly take Alt+click for moving windows, so only Alt+Enter is offered there.
  const thisChatOnlyHint =
    platform === 'linux'
      ? t('components.native-chat.composer.thisChatOnlyKeyHint', 'Alt+Enter: this chat only')
      : t(
          'components.native-chat.composer.thisChatOnlyHint',
          '{{modifier}}+Enter or {{modifier}}+click: this chat only',
          { modifier: platform === 'darwin' ? '⌥' : 'Alt' }
        )
  const renderChoice = (choice: SessionOptionSelectChoice) => {
    const label = nativeChatSessionChoiceLabel(choice, say)
    const current = choice.value === currentValue
    return (
      <AgentPickerModelRow
        key={choice.value}
        value={choice.value}
        label={label}
        detail={duplicateDetails.get(choice.value)}
        current={current}
        disabled={readOnly}
        onSelect={() => {
          const thisChatOnly = takeAltHeld()
          if (!current) {
            onSelect(choice.value, setsThisChatOnly && thisChatOnly ? { thisChatOnly } : undefined)
          } else if (modelIsThisChatOnly && !thisChatOnly) {
            onSelect(choice.value, { thisChatOnly: false })
          }
        }}
      />
    )
  }
  return (
    <Command
      surface="inline"
      density="model"
      // The agent picker's flat surface, so this list matches every other agent's.
      data-agent-launch-setup=""
      label={searchLabel}
      filter={modelChoiceFilter}
      defaultValue={currentValue}
      onKeyDownCapture={noteAlt}
      // cmdk selects a row on click, so read Alt there; pointerdown misses clicks from assistive tech.
      onClickCapture={noteAlt}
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
      {setsThisChatOnly && !readOnly ? (
        <div className="border-t px-3 py-1.5 text-xs text-muted-foreground">{thisChatOnlyHint}</div>
      ) : null}
    </Command>
  )
}
