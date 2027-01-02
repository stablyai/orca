import { useMemo, useRef, useState } from 'react'
import { FlatList, StyleSheet, Text, View } from 'react-native'
import type { BotChatTreeWorker } from '#shared/bots/chat-tree/bot-chat-tree'
import type { BotItemLinkRow } from '#shared/bots/items/bot-item-link-rows'
import {
  BOT_ITEM_LINK_KINDS,
  botItemLinkSearch,
  botItemLinkSearchIndex,
  type BotItemLinkFilter
} from '#shared/bots/items/bot-item-link-search'
import { SheetTopFade } from '../../components/bottom-drawer/sheet-top-fade'
import { usePageSurface } from '../../components/bottom-drawer/use-page-surface'
import {
  MobileSegmentedControl,
  type MobileSegment
} from '../../components/controls/MobileSegmentedControl'
import { MobileSearchField } from '../../components/controls/MobileSearchField'
import { LIST_LEADING_INSET } from '../../components/list/ListGroup'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import {
  botItemLinkSearchWords,
  MobileBotItemLinkRow,
  type BotItemLinkPress
} from './MobileBotItemLinkRow'
import { dragDismissesKeyboard } from '../../platform/keyboard/drag-dismisses-keyboard'
import { SearchScroll } from '../../components/list/SearchScroll'

export function MobileBotItemLinksPage({
  rows,
  bot,
  onOpenWorker,
  onOpenFile,
  onLongPress,
  onBack
}: {
  /** The item's rows, most important first, as its Links section orders them. */
  rows: readonly BotItemLinkRow[]
  bot: { id: string; name: string }
  onOpenWorker: (worker: BotChatTreeWorker) => void
  onOpenFile: (path: string) => void
  onLongPress: (press: BotItemLinkPress) => void
  onBack: () => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const surface = usePageSurface()
  const t = useMobileTranslation()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<BotItemLinkFilter>('all')
  const list = useRef<FlatList<BotItemLinkRow>>(null)
  const index = useMemo(
    () => botItemLinkSearchIndex(rows, (row) => botItemLinkSearchWords(row, t)),
    [rows, t]
  )
  const activeFilter: BotItemLinkFilter =
    filter === 'all' || index.counts[filter] > 0 ? filter : 'all'
  // Clear a vanished kind's stored selection so a later return does not jump back to it.
  if (activeFilter !== filter) {
    setFilter('all')
  }
  const result = useMemo(
    () => botItemLinkSearch(index, query, activeFilter),
    [index, query, activeFilter]
  )
  const labels: Record<BotItemLinkFilter, string> = {
    all: t('bots.share.all', 'All'),
    workers: t('agents.filterSheet.workers', 'Workers'),
    prs: t('tasks.providerViewProjection.pullRequests', 'PRs'),
    files: t('bots.panel.files', 'Files')
  }
  const segments: MobileSegment<BotItemLinkFilter>[] = (['all', ...BOT_ITEM_LINK_KINDS] as const)
    .filter((kind) => kind === 'all' || index.counts[kind] > 0)
    .map((kind) => ({
      value: kind,
      label: labels[kind],
      accessibilityLabel: `${labels[kind]} ${result.counts[kind]}`,
      trailing: (
        <Text style={[styles.count, kind === activeFilter && styles.countActive]}>
          {result.counts[kind]}
        </Text>
      )
    }))
  return (
    <View style={[styles.page, { backgroundColor: surface }]}>
      <SheetHeader
        title={t('bots.items.view.links', 'Links')}
        subtitle={String(result.rows.length)}
        onBack={{
          label: t('bots.panel.backTo', 'Back to {{name}}', {
            name: t('bots.items.view.title', 'Item')
          }),
          onPress: onBack,
          size: 44
        }}
      />
      <View style={styles.controls}>
        <MobileSearchField
          value={query}
          onChangeText={setQuery}
          placeholder={t('hostScreen.hostBottomBar.search', 'Search')}
        />
        <MobileSegmentedControl
          segments={segments}
          selected={activeFilter}
          onSelect={(next) => {
            list.current?.scrollToOffset({ offset: 0, animated: false })
            setFilter(next)
          }}
          onSheet
          scrollWhenCrowded
          tabs
          largeTargets
        />
      </View>
      <SheetTopFade list={list} />
      <FlatList
        ref={list}
        data={result.rows}
        keyExtractor={(row) => row.key}
        style={result.rows.length > 0 ? styles.list : styles.emptyList}
        keyboardShouldPersistTaps="handled"
        {...dragDismissesKeyboard()}
        showsVerticalScrollIndicator={false}
        ItemSeparatorComponent={Separator}
        ListEmptyComponent={
          <Text style={styles.empty}>{t('common.noMatch.title', 'No matches')}</Text>
        }
        renderItem={({ item }) => (
          <MobileBotItemLinkRow
            entry={item}
            bot={bot}
            onOpenWorker={onOpenWorker}
            onOpenFile={onOpenFile}
            onLongPress={onLongPress}
          />
        )}
      />
      <SearchScroll key={activeFilter} query={query} list={list} />
    </View>
  )
}

function Separator() {
  const styles = useThemedStyles(stylesSheet)
  return <View style={styles.separator} />
}

const stylesSheet = themedStyleSheet((colors) => ({
  page: { flex: 1 },
  controls: { gap: spacing.sm, paddingBottom: spacing.sm },
  // One card, as the item page draws its rows; it shrinks to a short list and scrolls a long one.
  list: {
    flexGrow: 0,
    flexShrink: 1,
    borderRadius: radii.group,
    overflow: 'hidden',
    backgroundColor: colors.sheetGroup,
    marginBottom: spacing.lg
  },
  emptyList: { flexGrow: 0, flexShrink: 1, marginBottom: spacing.lg },
  empty: {
    ...type.emptyBody,
    color: colors.textSecondary,
    textAlign: 'center',
    paddingVertical: spacing.xl
  },
  separator: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.separator,
    marginLeft: LIST_LEADING_INSET,
    marginRight: spacing.lg
  },
  count: { ...type.footnote, color: colors.textSecondary, fontVariant: ['tabular-nums'] },
  countActive: { color: colors.textPrimary }
}))
