import { useMemo, useState } from 'react'
import { FlatList, Keyboard, StyleSheet, View } from 'react-native'
import { MobileSearchField } from '../../../../components/controls/MobileSearchField'
import { MobileNoMatchState } from '../../../../components/feedback/MobileStateView'
import { LIST_ROW_PADDING } from '../../../../components/list/ListGroup'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { radii, spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColorScheme } from '../../../../theme/use-mobile-color-scheme'
import type {
  SessionOptionDescriptor,
  SessionOptionValue
} from '../../../../../../src/shared/native-chat/input/native-chat-session-options'
import { modelPickerSections } from '../../../../../../src/shared/agent-session/options/model-catalog/legacy-agent-models'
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
import {
  MobileNativeChatModelCliUpdateRow,
  modelCliUpdateMatch
} from './MobileNativeChatModelCliUpdateRow'
import type { MobileModelCliUpdate } from './use-mobile-model-cli-update'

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
  cliUpdate,
  onOpenUpdateFailure,
  onSetOption
}: {
  model: SessionOptionDescriptor
  disabled: boolean
  moreChoices: { shown: boolean; onToggle: () => void }
  cliUpdate: MobileModelCliUpdate | null
  onOpenUpdateFailure: () => void
  onSetOption: (value: SessionOptionValue) => void
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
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
    items = modelPickerSections({
      models: choices.filter((choice) => matches(texts.get(choice.value) ?? '')),
      current: [
        model.fallbackModel,
        model.kind.type === 'select' ? model.kind.currentValue : undefined
      ],
      query
    }).rows
  } else {
    items = browsedSelectItems(model, moreChoices)
  }
  const pick = (value: SessionOptionValue): void => {
    Keyboard.dismiss()
    onSetOption(value)
  }
  const updateMatch = modelCliUpdateMatch(cliUpdate, model, query)
  const only = matches && items.length === 1 ? items[0] : undefined
  return (
    <>
      <MobileSearchField
        value={query}
        onChangeText={setQuery}
        placeholder={t('chat.sessionOptionPickers.searchModels', 'Search models')}
        autoFocus={autoFocus}
        returnKeyType="done"
        onSubmitEditing={() => {
          if (only && typeof only !== 'string' && !disabled && model.settable) {
            pick(only.value)
          }
        }}
        style={styles.search}
      />
      {items.length === 0 ? (
        updateMatch ? null : (
          <MobileNoMatchState
            message={t('chat.sessionOptionPickers.noModelsMatch', 'No models match “{{query}}”', {
              query: query.trim()
            })}
            onClear={() => setQuery('')}
          />
        )
      ) : (
        <FlatList
          data={items}
          extraData={`${colorScheme}:${Boolean(matches)}`}
          keyExtractor={selectListItemKey}
          // Rows are built as they scroll in, so a broad search over hundreds of models stays cheap.
          renderItem={({ item }) =>
            selectItemRow(
              model,
              item,
              { disabled, onSetOption: pick, moreChoices, showLegacyTag: Boolean(matches) },
              t
            )
          }
          ItemSeparatorComponent={RowSeparator}
          style={styles.group}
          initialNumToRender={16}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          showsVerticalScrollIndicator={false}
        />
      )}
      {cliUpdate && updateMatch ? (
        <MobileNativeChatModelCliUpdateRow
          match={updateMatch}
          cliUpdate={cliUpdate}
          onOpenFailure={onOpenUpdateFailure}
        />
      ) : null}
    </>
  )
}

function RowSeparator(): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  return <View style={styles.separator} />
}

const stylesSheet = themedStyleSheet((colors) => ({
  search: {
    marginBottom: spacing.sm
  },
  // ListGroup's surface, as a list that scrolls under the pinned search and shrinks to few matches.
  group: {
    flexGrow: 0,
    flexShrink: 1,
    borderRadius: radii.surface,
    backgroundColor: colors.sheetGroup,
    overflow: 'hidden'
  },
  separator: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.borderSubtle,
    marginLeft: LIST_ROW_PADDING
  }
}))
