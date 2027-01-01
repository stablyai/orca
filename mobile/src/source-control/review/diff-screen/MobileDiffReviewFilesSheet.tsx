import { useMemo, useRef, useState } from 'react'
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native'
import { Check, ChevronDown, MessageSquare, Search } from 'lucide-react-native'
import {
  buildSourceControlTree,
  compactSourceControlTree,
  flattenSourceControlTree,
  type SourceControlTreeNode
} from '#shared/source-control/listing/source-control-tree'
import { STATUS_LABELS } from '#shared/git/status/git-status-labels'
import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '#shared/quick-open/quick-open-path-search'
import { foldSearchText } from '#shared/locale-lowercase-index'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import {
  mobileDiffReviewItemSubtitle,
  type MobileDiffReviewQueueItem
} from '../diff-state/mobile-diff-review-queue'
import { statusColor } from '../../changes/mobile-git-status'
import { pressedStyle, spacing, typography } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { DisclosureChevron } from '../../../components/list/DisclosureChevron'
import { MobileSearchField } from '../../../components/controls/MobileSearchField'
import { SheetTopFade } from '../../../components/bottom-drawer/sheet-top-fade'
import { SheetHeader } from '../../../components/nav-bar/SheetHeader'
import { MobileStateView } from '../../../components/feedback/MobileStateView'
import { MiddleCutFileName } from '../../../components/text/MiddleCutFileName'
import {
  canMarkMobileDiffReviewItemViewed,
  MobileDiffLineStats,
  ViewedCheckbox
} from './MobileDiffReviewFileSummary'
import { dragDismissesKeyboard } from '../../../platform/keyboard/drag-dismisses-keyboard'
import { SearchScroll } from '../../../components/list/SearchScroll'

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
const INDENT = spacing.lg
const LETTER_WIDTH = 14

/** Jump to file: the screen's queue as desktop's compact folder tree, with search and viewed boxes. */
export function MobileDiffReviewFilesSheet({
  queue,
  currentKey,
  subtitle,
  onSelect,
  onToggleViewed,
  onClose
}: Props) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const [query, setQuery] = useState('')
  const list = useRef<FlatList<(typeof rows)[number]>>(null)
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  const rows = useMemo(() => {
    const composedQuery = toComposedSearchQuery(foldSearchText(query.trim()))
    const matches = (path: string) =>
      includesComposedSearchText(foldSearchText(path), composedQuery)
    const entries: TreeEntry[] = queue
      .filter(
        ({ filePath, oldPath }) =>
          !composedQuery.lower || matches(filePath) || (oldPath !== undefined && matches(oldPath))
      )
      .map((item) => ({ path: item.filePath, item }))
    // Folders come first, as on desktop; files inside a folder keep the queue's next/previous order.
    const order = new Map(queue.map((item, index) => [item.key, index]))
    const tree = buildSourceControlTree(
      TREE_AREA,
      entries,
      (a, b) => (order.get(a.item.key) ?? 0) - (order.get(b.item.key) ?? 0)
    )
    return flattenSourceControlTree(
      compactSourceControlTree(tree),
      composedQuery.lower ? new Set() : collapsed
    )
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
    <View style={styles.sheet}>
      <SheetHeader
        title={t('components.diffReviewFilesSheet.title', 'Files')}
        subtitle={subtitle}
        trailing={{ label: t('common.done', 'Done'), symbol: 'check', onPress: onClose }}
      />
      <MobileSearchField
        value={query}
        onChangeText={setQuery}
        placeholder={t('components.diffReviewFilesSheet.search', 'Jump to file')}
        style={styles.search}
      />
      <SheetTopFade list={list} />
      <FlatList
        ref={list}
        data={rows}
        // A path can be both staged and unstaged in the all-files queue; the queue key tells them apart.
        keyExtractor={(row) => (row.type === 'file' ? row.entry.item.key : row.key)}
        keyboardShouldPersistTaps="handled"
        {...dragDismissesKeyboard()}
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
          <MobileStateView
            icon={Search}
            title={t('components.diffReviewFilesSheet.noMatches', 'No files match')}
          />
        }
      />
      <SearchScroll query={query} list={list} />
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
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ expanded }}
      aria-expanded={expanded}
      style={({ pressed }) => [
        styles.folderRow,
        { paddingLeft: spacing.lg + node.depth * INDENT },
        pressed && pressedStyle
      ]}
    >
      <DisclosureChevron expanded={expanded} collapsedDeg={-90} expandedDeg={0}>
        <ChevronDown size={13} color={colors.textMuted} strokeWidth={2.2} />
      </DisclosureChevron>
      <Text style={styles.folderName} numberOfLines={1}>
        {node.name}
      </Text>
      {node.type === 'directory' ? <Text style={styles.count}>{node.fileCount}</Text> : null}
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
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const deleted = item.status === 'deleted'
  return (
    <View style={[styles.fileRow, { paddingLeft: spacing.lg + depth * INDENT }]}>
      <Pressable
        onPress={onPress}
        accessibilityRole="button"
        // One path can be both staged and unstaged, so the label names which one this row opens.
        accessibilityLabel={`${item.filePath}, ${mobileDiffReviewItemSubtitle(item.scope, t)}`}
        accessibilityState={{ selected: current }}
        // The page reads only the aria form.
        aria-current={current || undefined}
        style={({ pressed }) => [styles.fileMain, pressed && pressedStyle]}
      >
        <Text style={[styles.status, { color: statusColor(item.status, colors) }]}>
          {STATUS_LABELS[item.status]}
        </Text>
        <View style={styles.fileName}>
          <MiddleCutFileName
            name={name}
            style={[styles.fileNameText, deleted && styles.deletedName]}
          />
        </View>
        {item.noteCount > 0 ? (
          <View style={styles.notes}>
            <MessageSquare size={12} color={colors.textMuted} strokeWidth={2} />
            <Text style={styles.count}>{item.noteCount}</Text>
          </View>
        ) : null}
        <MobileDiffLineStats added={item.added} removed={item.removed} />
        {/* The file on screen, marked as a pick is everywhere else. */}
        {current ? <Check size={17} color={colors.textPrimary} strokeWidth={2.4} /> : null}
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
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  sheet: {
    flex: 1,
    minHeight: 0
  },
  // On the sheet's own edge, where the rows' hairlines start and end.
  search: {
    marginBottom: spacing.sm
  },
  folderRow: {
    minHeight: 36,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingRight: spacing.lg
  },
  folderName: {
    flex: 1,
    minWidth: 0,
    color: colors.textSecondary,
    fontSize: typography.metaSize
  },
  count: {
    color: colors.textMuted,
    fontSize: typography.metaSize
  },
  fileRow: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingRight: spacing.lg,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderSubtle
  },
  fileMain: {
    flex: 1,
    minWidth: 0,
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm
  },
  status: {
    width: LETTER_WIDTH,
    fontFamily: typography.monoFamily,
    fontSize: typography.metaSize,
    fontWeight: '600'
  },
  fileName: {
    flex: 1,
    minWidth: 0
  },
  fileNameText: {
    color: colors.textPrimary,
    fontSize: typography.bodySize
  },
  deletedName: {
    color: colors.textMuted,
    textDecorationLine: 'line-through'
  },
  notes: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2
  }
}))
