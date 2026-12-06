import { useMemo, useState } from 'react'
import { FlatList, Keyboard, StyleSheet } from 'react-native'
import { SearchX } from 'lucide-react-native'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useMobileColorScheme } from '../../../../theme/use-mobile-color-scheme'
import { EmptyState } from '../../../../ui/components/EmptyState'
import { SearchField } from '../../../../ui/components/SearchField'
import { View } from '../../../../ui/primitives'
import type {
  SessionOptionDescriptor,
  SessionOptionValue
} from '../../../../../../src/shared/native-chat/input/native-chat-session-options'
import { nativeChatSessionChoiceLabel } from '../../../../../../src/shared/native-chat/input/session-options/native-chat-session-option-labels'
import {
  nativeChatModelSearchIndex,
  nativeChatModelSearchMatcher
} from '../../../../../../src/shared/native-chat/input/session-options/native-chat-model-search'
import { mobileNativeChatSessionOptionSay } from './native-chat-session-option-copy'
import {
  browsedSelectItems,
  selectItemRow,
  selectListItemKey,
  type SelectListItem
} from './MobileNativeChatSessionOptionRows'

// More than fits one sheet gets a search field; more than two sheets opens on it.
const SEARCH_FROM = 11
const FOCUS_FROM = 31

function browsableCount(model: SessionOptionDescriptor): number {
  return model.kind.type === 'select'
    ? model.kind.choices.filter((choice) => !choice.hidden).length
    : 0
}

/** An agent-picker model is one action row, not a list to search. */
export function modelListNeedsSearch(model: SessionOptionDescriptor | undefined): boolean {
  return model !== undefined && !model.action && browsableCount(model) >= SEARCH_FROM
}

/** The model page of a long catalog (an OpenRouter key lists hundreds): a pinned search over a virtualised list. */
export function MobileNativeChatModelSearchList({
  model,
  disabled,
  moreChoices,
  onSetOption
}: {
  model: SessionOptionDescriptor
  disabled: boolean
  moreChoices: { shown: boolean; onToggle: () => void }
  onSetOption: (value: SessionOptionValue) => void
}): React.JSX.Element {
  const colorScheme = useMobileColorScheme()
  const t = useMobileTranslation()
  const say = mobileNativeChatSessionOptionSay(t)
  const [query, setQuery] = useState('')
  // Decided on arrival, so a listing that grows mid-visit never raises the keyboard.
  const [autoFocus] = useState(() => browsableCount(model) >= FOCUS_FROM)
  const choices = model.kind.type === 'select' ? model.kind.choices : []
  const matches = useMemo(() => nativeChatModelSearchMatcher(query), [query])
  // A search lists every match, search-only and folded models included, as desktop does.
  let items: SelectListItem[]
  if (matches) {
    // Built on a list's first search and reused after, not on every keystroke.
    const texts = nativeChatModelSearchIndex(choices, (choice) =>
      nativeChatSessionChoiceLabel(choice, say, model.id)
    )
    items = choices.filter((choice) => matches(texts.get(choice.value) ?? ''))
  } else {
    items = browsedSelectItems(model, moreChoices)
  }
  const pick = (value: SessionOptionValue): void => {
    Keyboard.dismiss()
    onSetOption(value)
  }
  const only = matches && items.length === 1 ? items[0] : undefined
  return (
    <>
      <View className="mb-2">
        <SearchField
          value={query}
          onChangeText={setQuery}
          placeholder={t('chat.sessionOptionPickers.searchModels', 'Search models')}
          clearAccessibilityLabel={t('components.searchField.clearSearch', 'Clear search')}
          autoFocus={autoFocus}
          returnKeyType="done"
          onSubmitEditing={() => {
            if (only && typeof only !== 'string' && !disabled && model.settable) {
              pick(only.value)
            }
          }}
        />
      </View>
      {items.length === 0 ? (
        <EmptyState
          icon={SearchX}
          title={t('common.noMatch.title', 'No matches')}
          body={t('chat.sessionOptionPickers.noModelsMatch', 'No models match “{{query}}”', {
            query: query.trim()
          })}
          action={{
            label: t('common.noMatch.clearSearch', 'Clear search'),
            onPress: () => setQuery('')
          }}
        />
      ) : (
        // A grouped section's card, as a list that scrolls under the pinned search and shrinks to few matches.
        <View className="min-h-0 shrink grow-0 overflow-hidden rounded-lg bg-card">
          <FlatList
            data={items}
            extraData={colorScheme}
            keyExtractor={selectListItemKey}
            // Rows are built as they scroll in, so a broad search over hundreds of models stays cheap.
            renderItem={({ item }) =>
              selectItemRow(model, item, { disabled, onSetOption: pick, moreChoices }, t)
            }
            ItemSeparatorComponent={RowSeparator}
            style={LIST_FIT}
            initialNumToRender={16}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            showsVerticalScrollIndicator={false}
          />
        </View>
      )}
    </>
  )
}

// FlatList takes no className; it shrinks to few matches instead of filling the card.
const LIST_FIT = { flexGrow: 0 } as const

function RowSeparator(): React.JSX.Element {
  return <View className="ml-4 bg-separator" style={{ height: StyleSheet.hairlineWidth }} />
}
