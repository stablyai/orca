import { useMemo, useRef, useState } from 'react'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandList
} from '@/components/ui/command'
import { useTranslate } from '@/i18n/use-translate'
import type {
  SessionOptionsCliUpdate,
  SessionOptionSelectChoice
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import { nativeChatSessionChoiceLabel } from '../../../../../../../shared/native-chat/input/session-options/native-chat-session-option-labels'
import { nativeChatModelDuplicateNameDetails } from '../../../../../../../shared/native-chat/input/session-options/native-chat-model-duplicate-names'
import {
  nativeChatModelSearchIndex,
  nativeChatModelSearchMatcher,
  nativeChatModelSearchText
} from '../../../../../../../shared/native-chat/input/session-options/native-chat-model-search'
import {
  favoriteRows,
  favoritesFirst
} from '#shared/agent-session/options/model-catalog/model-favorites'
import { sayNativeChatSessionOptionTranslated as say } from './native-chat-session-option-labels-text'
import { NativeChatSessionOptionWriteGroup } from './NativeChatSessionOptionWriteGroup'
import { modelPickerSections } from '../../../../../../../shared/agent-session/options/model-catalog/legacy-agent-models'
import { AgentPickerModelRow } from '../../../../agent/AgentPickerModelRow'
import { AgentPickerLegacyModelsToggle } from '../../../../agent/AgentPickerLegacyModelsToggle'
import { useLegacyModelsExpanded } from '../../../../agent/use-legacy-models-expanded'
import { useSetupModelHighlight } from '../../../../agent/use-setup-model-highlight'
import { useFavoriteModels } from '../../../../agent/use-favorite-models'
import { NativeChatModelCliUpdatePrompt } from './NativeChatModelCliUpdatePrompt'
import { resolveModelCliUpdatePrompt } from '#shared/native-chat/input/session-options/native-chat-model-cli-update'

/** A drag inside the pinned Favorites group carries the dragged model id. */
const FAVORITE_DRAG_TYPE = 'application/x-orca-model-favorite'

function startFavoriteDrag(event: React.DragEvent<HTMLDivElement>, modelId: string): void {
  event.dataTransfer.setData(FAVORITE_DRAG_TYPE, modelId)
  event.dataTransfer.effectAllowed = 'move'
}

function allowFavoriteDrop(event: React.DragEvent<HTMLDivElement>): void {
  if (event.dataTransfer.types.includes(FAVORITE_DRAG_TYPE)) {
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
  }
}

type NativeChatModelComboboxProps = {
  choices: readonly SessionOptionSelectChoice[]
  currentValue: string | undefined
  /** Choices stay listed and searchable, but cannot be picked. */
  readOnly: boolean
  readOnlyReason: string | null
  /** A write is in flight; the rows take no pick until it settles, and the search stays usable. */
  busy: boolean
  /** Called for every pick, the current model too; the caller decides whether it writes. The list stays as it is. */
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
  const favorites = useFavoriteModels()
  const searchLabel =
    placeholder ?? t('components.native-chat.composer.searchModels', 'Search models…')
  const search = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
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
  const sections = modelPickerSections({
    models: choices,
    current: currentValue,
    query: searching ? query : '',
    expanded: legacyExpanded
  })
  // Starred rows leave the catalog order for the pinned group, and top the results while searching.
  const pinnedRows = useMemo(
    () => (searching ? [] : favoriteRows(choices, favorites.ids)),
    [searching, choices, favorites.ids]
  )
  const pinnedIds = useMemo(() => new Set(pinnedRows.map((choice) => choice.value)), [pinnedRows])
  const mainRows = searching
    ? favoritesFirst(sections.rows, favorites.ids)
    : sections.rows.filter((choice) => !pinnedIds.has(choice.value))
  const listedModelIds = useMemo(() => new Set(choices.map((choice) => choice.value)), [choices])
  // A model the CLI already lists is pickable, whatever the list says it needs.
  const promptMatch = useMemo(
    () => resolveModelCliUpdatePrompt(cliUpdate, listedModelIds, query),
    [cliUpdate, listedModelIds, query]
  )
  const duplicateDetails = nativeChatModelDuplicateNameDetails(
    [...sections.rows, ...(sections.legacy?.rows ?? []), ...pinnedRows],
    (choice) => nativeChatSessionChoiceLabel(choice, say)
  )
  const renderChoice = (choice: SessionOptionSelectChoice, pinnedIndex?: number) => {
    const label = nativeChatSessionChoiceLabel(choice, say)
    const current = choice.value === currentValue
    return (
      <AgentPickerModelRow
        key={choice.value}
        value={choice.value}
        label={label}
        detail={duplicateDetails.get(choice.value)}
        legacy={Boolean(choice.legacy && (searching || pinnedIndex !== undefined))}
        current={current}
        disabled={readOnly}
        favorite={favorites.isFavorite(choice.value)}
        onToggleFavorite={readOnly ? undefined : () => favorites.toggle(choice.value)}
        dragProps={
          pinnedIndex === undefined
            ? undefined
            : {
                draggable: true,
                onDragStart: (event) => startFavoriteDrag(event, choice.value),
                onDragOver: allowFavoriteDrop,
                onDrop: (event) => {
                  const dragged = event.dataTransfer.getData(FAVORITE_DRAG_TYPE)
                  if (dragged && dragged !== choice.value) {
                    favorites.move(dragged, pinnedIndex)
                  }
                }
              }
        }
        onSelect={() => onSelect(choice.value)}
      />
    )
  }
  const start =
    currentValue !== undefined &&
    (sections.rows.some((choice) => choice.value === currentValue) ||
      sections.legacy?.rows.some((choice) => choice.value === currentValue) ||
      pinnedIds.has(currentValue))
      ? currentValue
      : undefined
  const highlight = useSetupModelHighlight(list, start, searching ? query : '', choices.length)
  return (
    <div className="contents" onKeyDown={highlight.endKey}>
      <Command
        ref={list}
        surface="inline"
        density="model"
        // The agent picker's flat surface, so this list matches every other agent's.
        data-agent-launch-setup=""
        label={searchLabel}
        filter={modelChoiceFilter}
        {...highlight.command}
        onKeyDown={highlight.onKeyDown}
      >
        <CommandInput
          ref={search}
          placeholder={searchLabel}
          value={query}
          onValueChange={setQuery}
        />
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
          {!promptMatch ? (
            <CommandEmpty>
              {t('components.native-chat.composer.noModelsMatch', 'No models match your search.')}
            </CommandEmpty>
          ) : null}
          {cliUpdate && promptMatch ? (
            <NativeChatModelCliUpdatePrompt match={promptMatch} cliUpdate={cliUpdate} />
          ) : null}
          <NativeChatSessionOptionWriteGroup busy={busy}>
            {/* Pinned shortcut group: starred models in their starred order, drag to reorder. */}
            {pinnedRows.length > 0 ? (
              <CommandGroup
                heading={t('components.native-chat.composer.favoriteModels', 'Favorites')}
              >
                {pinnedRows.map((choice, index) => renderChoice(choice, index))}
              </CommandGroup>
            ) : null}
            <CommandGroup>
              {/* One keyed array, so a row moving between sections keeps its highlight. */}
              {[
                ...mainRows.map((choice) => renderChoice(choice)),
                <AgentPickerLegacyModelsToggle
                  key="legacy-toggle"
                  total={sections.legacy?.count ?? 0}
                  expanded={legacyExpanded}
                  selection="palette"
                  onToggle={toggleLegacy}
                />,
                ...(sections.legacy?.rows ?? []).map((choice) => renderChoice(choice))
              ]}
            </CommandGroup>
          </NativeChatSessionOptionWriteGroup>
        </CommandList>
      </Command>
    </div>
  )
}
