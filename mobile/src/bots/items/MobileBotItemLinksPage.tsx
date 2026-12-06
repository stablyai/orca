import { useMemo, useRef, useState } from 'react'
import { FlatList } from 'react-native'
import type { BotChatTreeWorker } from '../../../../src/shared/bots/bot-chat-tree'
import type { BotItemLinkRow } from '../../../../src/shared/bots/bot-item-link-rows'
import {
  BOT_ITEM_LINK_KINDS,
  botItemLinkSearch,
  botItemLinkSearchIndex,
  type BotItemLinkFilter
} from '../../../../src/shared/bots/bot-item-link-search'
import {
  MobileSegmentedControl,
  type MobileSegment
} from '../../components/controls/MobileSegmentedControl'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { ListRowSeparatorContext } from '../../ui/components/ListRow'
import { SearchField } from '../../ui/components/SearchField'
import { Text } from '../../ui/components/Text'
import { cn, View } from '../../ui/primitives'
import {
  botItemLinkSearchWords,
  MobileBotItemLinkRow,
  type BotItemLinkPress
} from './MobileBotItemLinkRow'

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
        <Text variant="footnote" tone={kind === activeFilter ? 'foreground' : 'muted'}>
          {result.counts[kind]}
        </Text>
      )
    }))
  const scrollToStart = () => list.current?.scrollToOffset({ offset: 0, animated: false })
  return (
    <View className="flex-1 bg-popover">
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
      <View className="gap-2 pb-2">
        <SearchField
          value={query}
          onChangeText={(text) => {
            scrollToStart()
            setQuery(text)
          }}
          placeholder={t('hostScreen.hostBottomBar.search', 'Search')}
          clearAccessibilityLabel={t('components.searchField.clearSearch', 'Clear search')}
        />
        <MobileSegmentedControl
          segments={segments}
          selected={activeFilter}
          onSelect={(next) => {
            scrollToStart()
            setFilter(next)
          }}
          onSheet
          scrollWhenCrowded
          tabs
          largeTargets
        />
      </View>
      {/* One card, as the item page draws its rows; it shrinks to a short list and scrolls a long one. */}
      <View
        className={cn(
          'mb-4 shrink',
          result.rows.length > 0 && 'overflow-hidden rounded-lg bg-card'
        )}
      >
        <FlatList
          ref={list}
          data={result.rows}
          keyExtractor={(row) => row.key}
          // The last row's hairline moves with the count.
          extraData={result.rows.length}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          showsVerticalScrollIndicator={false}
          ListEmptyComponent={
            <Text variant="subhead" tone="muted" className="py-8 text-center">
              {t('common.noMatch.title', 'No matches')}
            </Text>
          }
          renderItem={({ item, index }) => (
            // Each row draws its own hairline, inset to its text, as in a ListSection.
            <ListRowSeparatorContext value={index < result.rows.length - 1}>
              <MobileBotItemLinkRow
                entry={item}
                bot={bot}
                onOpenWorker={onOpenWorker}
                onOpenFile={onOpenFile}
                onLongPress={onLongPress}
              />
            </ListRowSeparatorContext>
          )}
        />
      </View>
    </View>
  )
}
