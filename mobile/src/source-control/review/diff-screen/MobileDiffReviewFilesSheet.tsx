import { useMemo, useState } from 'react'
import { FlatList, StyleSheet } from 'react-native'
import { ChevronDown, MessageSquare, Search } from 'lucide-react-native'
import {
  buildSourceControlTree,
  compactSourceControlTree,
  flattenSourceControlTree,
  type SourceControlTreeNode
} from '../../../../../src/shared/source-control/listing/source-control-tree'
import { STATUS_LABELS } from '../../../../../src/shared/git/status/git-status-labels'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import {
  mobileDiffReviewItemSubtitle,
  type MobileDiffReviewQueueItem
} from '../diff-state/mobile-diff-review-queue'
import { DisclosureChevron } from '../../../components/list/DisclosureChevron'
import { MotionSurface, Pressable, View } from '../../../ui/primitives'
import { Text } from '../../../ui/components/Text'
import { EmptyState } from '../../../ui/components/EmptyState'
import { SearchField } from '../../../ui/components/SearchField'
import { SheetHeader } from '../../../ui/components/sheet-header'
import { CheckGlyph } from '../../../ui/glyphs'
import { Icon } from '../../../ui/icon'
import { pressScaleStyle } from '../../../ui/press'
import { useUiColors } from '../../../ui/theme/use-ui-colors'
import { MiddleCutName } from '../../changes/MiddleCutName'
import { gitFileStatusTone, toneTextTone } from '../status/pr-status-tone'
import {
  canMarkMobileDiffReviewItemViewed,
  MobileDiffLineStats,
  ViewedCheckbox
} from './MobileDiffReviewFileSummary'

type TreeEntry = { path: string; item: MobileDiffReviewQueueItem }

type Props = {
  queue: readonly MobileDiffReviewQueueItem[]
  currentKey: string | null
  subtitle: string
  onSelect: (item: MobileDiffReviewQueueItem) => void
  onToggleViewed: (item: MobileDiffReviewQueueItem) => void
  onClose: () => void
}

const TREE_AREA = 'files'
// The 16 row inset, then 16 more per folder level.
const ROW_INSET = 16
const INDENT = 16

/** Jump to file: the screen's queue as desktop's compact folder tree, with search and viewed boxes. */
export function MobileDiffReviewFilesSheet({
  queue,
  currentKey,
  subtitle,
  onSelect,
  onToggleViewed,
  onClose
}: Props) {
  const t = useMobileTranslation()
  const [query, setQuery] = useState('')
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const entries: TreeEntry[] = queue
      .filter((item) => !needle || item.filePath.toLowerCase().includes(needle))
      .map((item) => ({ path: item.filePath, item }))
    // Folders come first, as on desktop; files inside a folder keep the queue's next/previous order.
    const order = new Map(queue.map((item, index) => [item.key, index]))
    const tree = buildSourceControlTree(
      TREE_AREA,
      entries,
      (a, b) => (order.get(a.item.key) ?? 0) - (order.get(b.item.key) ?? 0)
    )
    return flattenSourceControlTree(compactSourceControlTree(tree), needle ? new Set() : collapsed)
  }, [collapsed, query, queue])

  const toggleFolder = (key: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(key)) {
        next.delete(key)
      } else {
        next.add(key)
      }
      return next
    })

  return (
    <View className="min-h-0 flex-1">
      {/* Paper's picker sheet: ✕ closes, a pick closes; the file on screen has the brand check. */}
      <SheetHeader
        kind="picker"
        title={t('components.diffReviewFilesSheet.title', 'Files')}
        onClose={onClose}
        closeLabel={t('common.done', 'Done')}
      />
      <Text variant="footnote" tone="muted" numberOfLines={1} className="px-4 text-center">
        {subtitle}
      </Text>
      <View className="px-4 py-2">
        <SearchField
          value={query}
          onChangeText={setQuery}
          placeholder={t('components.diffReviewFilesSheet.search', 'Jump to file')}
          clearAccessibilityLabel={t('components.searchField.clearSearch', 'Clear search')}
        />
      </View>
      <FlatList
        data={rows}
        // A path can be both staged and unstaged in the all-files queue; the queue key tells them apart.
        keyExtractor={(row) => (row.type === 'file' ? row.entry.item.key : row.key)}
        keyboardShouldPersistTaps="handled"
        renderItem={({ item: row }) =>
          row.type === 'directory' ? (
            <FolderRow
              node={row}
              expanded={query.trim() !== '' || !collapsed.has(row.key)}
              onPress={() => toggleFolder(row.key)}
            />
          ) : (
            <FileRow
              item={row.entry.item}
              name={row.name}
              depth={row.depth}
              current={row.entry.item.key === currentKey}
              onPress={() => onSelect(row.entry.item)}
              onToggleViewed={() => onToggleViewed(row.entry.item)}
            />
          )
        }
        ListEmptyComponent={
          <EmptyState
            icon={Search}
            title={t('components.diffReviewFilesSheet.noMatches', 'No files match')}
            className="py-12"
          />
        }
      />
    </View>
  )
}

function FolderRow({
  node,
  expanded,
  onPress
}: {
  node: SourceControlTreeNode<TreeEntry, string>
  expanded: boolean
  onPress: () => void
}) {
  const colors = useUiColors()
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityState={{ expanded }}>
      {({ pressed }) => (
        <MotionSurface
          className="min-h-9 flex-row items-center gap-1 pr-4"
          style={[
            { paddingLeft: ROW_INSET + node.depth * INDENT },
            // A dense tree row: the press is the opacity alone.
            pressScaleStyle(pressed, true)
          ]}
        >
          <DisclosureChevron expanded={expanded} collapsedDeg={-90} expandedDeg={0}>
            <Icon icon={ChevronDown} size={16} color={colors.faintForeground} />
          </DisclosureChevron>
          <Text variant="footnote" tone="muted" numberOfLines={1} className="min-w-0 flex-1">
            {node.name}
          </Text>
          {node.type === 'directory' ? (
            <Text variant="footnote" tone="muted">
              {node.fileCount}
            </Text>
          ) : null}
        </MotionSurface>
      )}
    </Pressable>
  )
}

function FileRow({
  item,
  name,
  depth,
  current,
  onPress,
  onToggleViewed
}: {
  item: MobileDiffReviewQueueItem
  name: string
  depth: number
  current: boolean
  onPress: () => void
  onToggleViewed: () => void
}) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const deleted = item.status === 'deleted'
  return (
    <View
      className="min-h-11 flex-row items-center gap-3 pr-4"
      style={{ paddingLeft: ROW_INSET + depth * INDENT }}
    >
      <Pressable
        onPress={onPress}
        accessibilityRole="button"
        // One path can be both staged and unstaged, so the label names which one this row opens.
        accessibilityLabel={`${item.filePath}, ${mobileDiffReviewItemSubtitle(item.scope, t)}`}
        accessibilityState={{ selected: current }}
        className="min-w-0 flex-1"
      >
        {({ pressed }) => (
          <MotionSurface
            className="min-h-11 flex-row items-center gap-2"
            // A dense tree row: the press is the opacity alone.
            style={pressScaleStyle(pressed, true)}
          >
            <Text
              variant="mono"
              weight="semibold"
              tone={toneTextTone(gitFileStatusTone(item.status))}
              className="w-3.5"
            >
              {STATUS_LABELS[item.status]}
            </Text>
            <View className="min-w-0 flex-1">
              <MiddleCutName
                name={name}
                tone={deleted ? 'muted' : 'foreground'}
                className={deleted ? 'line-through' : undefined}
              />
            </View>
            {item.noteCount > 0 ? (
              <View className="flex-row items-center gap-0.5">
                <Icon icon={MessageSquare} size={16} color={colors.mutedForeground} />
                <Text variant="footnote" tone="muted">
                  {item.noteCount}
                </Text>
              </View>
            ) : null}
            <MobileDiffLineStats added={item.added} removed={item.removed} />
            {/* The file on screen: Paper's selected check. */}
            {current ? <Icon icon={CheckGlyph} size={20} color={colors.brandText} /> : null}
          </MotionSurface>
        )}
      </Pressable>
      {canMarkMobileDiffReviewItemViewed(item) ? (
        <ViewedCheckbox
          viewed={item.isReviewed}
          onPress={onToggleViewed}
          accessibilityLabel={t('components.diffReviewFilesSheet.viewedFile', '{{path}} viewed', {
            path: item.filePath
          })}
        />
      ) : null}
      <View
        pointerEvents="none"
        className="absolute right-0 bottom-0 bg-separator"
        style={{ left: ROW_INSET + depth * INDENT, height: StyleSheet.hairlineWidth }}
      />
    </View>
  )
}
