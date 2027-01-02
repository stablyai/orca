import { classifyMobileArtifact } from '../preview/mobile-artifact-kind'
import { playableMobileFileMediaMime } from '../media/mobile-file-media'
import { memo, useCallback, useLayoutEffect, useRef } from 'react'
import { ActivityIndicator, Pressable, Text, View, type ListRenderItem } from 'react-native'
import {
  ChevronRight,
  CircleSlash,
  File,
  FileText,
  Film,
  Folder,
  Image as ImageIcon,
  Link
} from 'lucide-react-native'
import { STATUS_LABELS } from '#shared/git/status/git-status-labels'
import type { GitFileStatus } from '#shared/git/status/git-status-types'
import { statusColor } from '../../source-control/changes/mobile-git-status'
import { DisclosureChevron } from '../../components/list/DisclosureChevron'
import { MOTION_ROLES } from '../../components/motion/motion-roles'
import { useShownAfter } from '../../components/motion/use-shown-after'
import type { DecorateFileRow } from './use-mobile-file-explorer-decorations'
import { triggerMediumImpact, triggerSelection } from '../../platform/haptics/haptics'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { layout, spacing, type MobilePalette } from '../../theme/mobile-theme'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import {
  DIRECTORY_PAGE_SIZE,
  type FileExplorerRow,
  type FolderPagingNode,
  isMarkdownPath,
  type ToggleDirectory,
  type TreeNode
} from './file-tree'
import type { FolderPagingStatus } from './use-mobile-file-explorer-paging'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { fileExplorerStylesSheet } from './mobile-file-explorer-styles'
import { TailClippedText } from '../../components/list/TailClippedText'
import { MiddleCutFileName } from '../../components/text/MiddleCutFileName'
import { MobileFileExplorerUploadRow } from './mobile-file-explorer-upload-row'
import { useThemedStyles } from '../../theme/themed-styles'
import {
  MobileFileExplorerContentHitRow,
  MobileFileExplorerContentSection
} from './mobile-file-explorer-content-hit-row'

type Props = {
  item: FileExplorerRow
  maximumIndentation: number
  /** Only folders read it; a per-row value so one toggle re-renders just that row. */
  isExpanded: boolean
  decorate: DecorateFileRow
  onPreviewFile: (
    relativePath: string,
    displayName: string,
    at?: { line: number; column: number }
  ) => void
  onOpenSymlink?: (node: TreeNode) => void
  onRetryDirectory: (relativePath: string) => void
  onToggleDirectory: ToggleDirectory
  /** A finger is down on a closed folder: read it now, so its files are there when it opens. */
  onPressDirectory: (relativePath: string) => void
  onOpenActions: (node: TreeNode) => void
  pagingStatus: FolderPagingStatus | undefined
  onShowMore: (relativePath: string) => void
}

const INDENT_PER_LEVEL = spacing.lg

function formatCount(count: number, locale: string): string {
  return count.toLocaleString(locale)
}

/** The tree's renderItem: per-row props only, so a toggle re-renders the rows it changes. */
export function useFileExplorerRowRenderer({
  expanded,
  folderPaging,
  onOpenActions,
  ...shared
}: Omit<Props, 'item' | 'isExpanded' | 'pagingStatus'> & {
  expanded: ReadonlySet<string>
  folderPaging: ReadonlyMap<string, FolderPagingStatus>
}): ListRenderItem<FileExplorerRow> {
  // The actions hook hands out a new opener each render; a stable one keeps the memoised rows still.
  const openActionsRef = useRef(onOpenActions)
  useLayoutEffect(() => {
    openActionsRef.current = onOpenActions
  })
  const openActions = useCallback((node: TreeNode) => openActionsRef.current(node), [])
  const {
    maximumIndentation,
    decorate,
    onPreviewFile,
    onOpenSymlink,
    onRetryDirectory,
    onToggleDirectory,
    onPressDirectory,
    onShowMore
  } = shared
  return useCallback(
    ({ item }) => (
      <MobileFileExplorerRow
        item={item}
        maximumIndentation={maximumIndentation}
        isExpanded={
          item.kind === 'directory' && expanded.has(item.folderChain?.[0] ?? item.relativePath)
        }
        decorate={decorate}
        onPreviewFile={onPreviewFile}
        onOpenSymlink={onOpenSymlink}
        onRetryDirectory={onRetryDirectory}
        onToggleDirectory={onToggleDirectory}
        onPressDirectory={onPressDirectory}
        onOpenActions={openActions}
        pagingStatus={item.kind === 'more' ? folderPaging.get(item.relativePath) : undefined}
        onShowMore={onShowMore}
      />
    ),
    [
      decorate,
      expanded,
      folderPaging,
      maximumIndentation,
      onOpenSymlink,
      onPressDirectory,
      onPreviewFile,
      onRetryDirectory,
      onShowMore,
      onToggleDirectory,
      openActions
    ]
  )
}

const MobileFileExplorerRow = memo(function MobileFileExplorerRow(props: Props) {
  const styles = useThemedStyles(fileExplorerStylesSheet)
  const t = useMobileTranslation()
  const {
    item,
    maximumIndentation,
    isExpanded,
    decorate,
    onPreviewFile,
    onOpenSymlink,
    onRetryDirectory,
    onToggleDirectory,
    onPressDirectory,
    onOpenActions,
    pagingStatus,
    onShowMore
  } = props
  const paddingLeft =
    layout.screenInset + Math.min(item.depth * INDENT_PER_LEVEL, maximumIndentation)

  if (item.kind === 'error') {
    return (
      <View style={[styles.inlineStatusRow, { paddingLeft }]}>
        <View style={styles.iconSlot} />
        <Text style={styles.inlineErrorText} numberOfLines={1}>
          {item.message || t('files.fileExplorerRow.loadFolderFailed', 'Unable to load folder')}
        </Text>
        <Pressable
          style={({ pressed }) => [styles.inlineRetryButton, pressed && styles.rowPressed]}
          onPress={() => onRetryDirectory(item.relativePath)}
          accessibilityRole="button"
          accessibilityLabel={t('files.fileExplorerRow.retryLoading', 'Retry loading {{path}}', {
            path: item.relativePath
          })}
        >
          <Text style={styles.inlineRetryText}>{t('common.retry', 'Retry')}</Text>
        </Pressable>
      </View>
    )
  }

  if (item.kind === 'upload') {
    return <MobileFileExplorerUploadRow item={item} paddingLeft={paddingLeft} />
  }

  if (item.kind === 'more') {
    return (
      <FolderPagingRow
        item={item}
        paddingLeft={paddingLeft}
        status={pagingStatus}
        onShowMore={onShowMore}
      />
    )
  }

  if (item.kind === 'section') {
    return <MobileFileExplorerContentSection />
  }

  if (item.kind === 'contentHit') {
    return <MobileFileExplorerContentHitRow item={item} onOpen={onPreviewFile} />
  }

  if (isTreeNode(item)) {
    return (
      <TreeRow
        item={item}
        paddingLeft={paddingLeft}
        isExpanded={isExpanded}
        decorate={decorate}
        onPreviewFile={onPreviewFile}
        onOpenSymlink={onOpenSymlink}
        onToggleDirectory={onToggleDirectory}
        onPressDirectory={onPressDirectory}
        onOpenActions={onOpenActions}
      />
    )
  }

  return null
})

function FolderPagingRow(props: {
  item: FolderPagingNode
  paddingLeft: number
  status: FolderPagingStatus | undefined
  onShowMore: (relativePath: string) => void
}) {
  const styles = useThemedStyles(fileExplorerStylesSheet)
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const locale = intlLocaleFor(useMobileUiLocale())
  const { item, paddingLeft, status, onShowMore } = props
  const counts = {
    loaded: formatCount(item.loaded, locale),
    total: formatCount(item.total, locale)
  }
  const busy = status === 'loading'

  if (status === 'failed') {
    return (
      <View style={[styles.inlineStatusRow, { paddingLeft }]}>
        <View style={styles.iconSlot} />
        <Text style={styles.inlineErrorText} numberOfLines={1}>
          {t('files.fileExplorerRow.loadFolderFailed', 'Unable to load folder')}
        </Text>
        <Pressable
          style={({ pressed }) => [styles.inlineRetryButton, pressed && styles.rowPressed]}
          onPress={() => onShowMore(item.relativePath)}
          accessibilityRole="button"
          accessibilityLabel={t('files.fileExplorerRow.retryLoading', 'Retry loading {{path}}', {
            path: item.relativePath
          })}
        >
          <Text style={styles.inlineRetryText}>{t('common.retry', 'Retry')}</Text>
        </Pressable>
      </View>
    )
  }

  return (
    <Pressable
      style={({ pressed }) => [styles.row, { paddingLeft }, pressed && styles.rowPressed]}
      disabled={busy}
      accessibilityRole="button"
      onPress={() => onShowMore(item.relativePath)}
    >
      <View style={styles.iconSlot}>
        {busy ? <ActivityIndicator size="small" color={colors.textSecondary} /> : null}
      </View>
      <Text style={[styles.rowTextBlock, styles.showMoreText]} numberOfLines={1}>
        {busy
          ? t('files.fileExplorerRow.loading', 'Loading…')
          : t('files.fileExplorerRow.showMore', 'Show {{rows}} more', {
              rows: formatCount(Math.min(DIRECTORY_PAGE_SIZE, item.total - item.loaded), locale)
            })}
      </Text>
      <Text style={styles.entryCount}>
        {t('files.fileExplorerRow.loadedOfTotal', '{{loaded}} of {{total}}', counts)}
      </Text>
    </Pressable>
  )
}

// As desktop's tree: a modified letter is amber, so it doesn't read as dimmed like an ignored one.
function treeStatusColor(status: GitFileStatus, colors: MobilePalette): string {
  return status === 'modified' ? colors.gitDecorationModified : statusColor(status, colors)
}

function isTreeNode(item: FileExplorerRow): item is TreeNode {
  return item.kind === 'directory' || item.kind === 'text' || item.kind === 'binary'
}

function TreeRow(props: {
  item: TreeNode
  paddingLeft: number
  isExpanded: boolean
  decorate: DecorateFileRow
  onPreviewFile: (relativePath: string, displayName: string) => void
  onOpenSymlink?: (node: TreeNode) => void
  onToggleDirectory: ToggleDirectory
  onPressDirectory: (relativePath: string) => void
  onOpenActions: (node: TreeNode) => void
}) {
  const styles = useThemedStyles(fileExplorerStylesSheet)
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const locale = intlLocaleFor(useMobileUiLocale())
  const {
    item,
    paddingLeft,
    isExpanded,
    decorate,
    onPreviewFile,
    onOpenSymlink,
    onToggleDirectory,
    onPressDirectory,
    onOpenActions
  } = props
  const displayName = item.folderChain
    ? item.relativePath.slice(item.folderChain[0].lastIndexOf('/') + 1)
    : item.name
  const isDirectory = item.kind === 'directory'
  const isLinkedFolder = isDirectory && item.isSymlink === true
  const { status, ignored } = decorate(item.relativePath, isDirectory)
  const isImage = item.kind === 'binary' && classifyMobileArtifact(item.relativePath) === 'image'
  const isVideo =
    item.kind === 'binary' &&
    playableMobileFileMediaMime(item.relativePath)?.startsWith('video/') === true
  const markdown = item.kind === 'text' && isMarkdownPath(item.relativePath)
  // The files usually come before then; only a real wait turns the arrow into a spinner.
  const showsLoading = useShownAfter(item.loading === true, MOTION_ROLES.contentSwap.spinnerDelayMs)
  // A search result sits flush left with its folder under the name; tree rows indent instead.
  const result = item.folder !== undefined

  return (
    <Pressable
      style={({ pressed }) => [
        styles.row,
        result ? styles.resultRow : { paddingLeft },
        pressed && styles.rowPressed
      ]}
      accessibilityRole="button"
      accessibilityState={{ expanded: isDirectory && !result ? isExpanded : undefined }}
      aria-expanded={isDirectory && !result ? isExpanded : undefined}
      onPressIn={isDirectory && !isExpanded ? () => onPressDirectory(item.relativePath) : undefined}
      onLongPress={() => {
        triggerMediumImpact()
        onOpenActions(item)
      }}
      delayLongPress={400}
      onPress={() => {
        if (isDirectory) {
          // Expanding a folder toggles in place; opening a file navigates and stays quiet.
          triggerSelection()
          onToggleDirectory(item.relativePath, item.folderChain)
        } else if (item.isSymlink && onOpenSymlink) {
          onOpenSymlink(item)
        } else {
          onPreviewFile(item.relativePath, item.name)
        }
      }}
      accessibilityLabel={
        isLinkedFolder
          ? t('files.fileExplorerRow.openLinkedFolder', 'Open linked folder {{name}}', {
              name: displayName
            })
          : isDirectory
            ? t('files.fileExplorerRow.openFolder', 'Open folder {{name}}', { name: displayName })
            : t('files.fileExplorerRow.previewFile', 'Preview file {{name}}', { name: item.name })
      }
    >
      <View style={styles.iconSlot}>
        {isDirectory ? (
          <Folder size={18} color={colors.textSecondary} />
        ) : item.isSymlink ? (
          <Link size={18} color={colors.textSecondary} />
        ) : markdown ? (
          <FileText size={18} color={colors.textSecondary} />
        ) : isImage ? (
          <ImageIcon size={18} color={colors.textSecondary} />
        ) : isVideo ? (
          <Film size={18} color={colors.textSecondary} />
        ) : (
          <File size={18} color={colors.textSecondary} />
        )}
      </View>
      <View style={styles.rowTextBlock}>
        <MiddleCutFileName
          name={displayName}
          style={[styles.rowTitle, ignored && styles.rowTitleIgnored]}
        />
        {result && item.folder ? (
          <TailClippedText style={styles.rowFolder}>{item.folder}</TailClippedText>
        ) : null}
      </View>
      {item.entryCount !== undefined ? (
        <Text style={styles.entryCount}>{formatCount(item.entryCount, locale)}</Text>
      ) : null}
      {isLinkedFolder ? <Link size={13} color={colors.textMuted} /> : null}
      {status ? (
        <Text style={[styles.statusLetter, { color: treeStatusColor(status, colors) }]}>
          {STATUS_LABELS[status]}
        </Text>
      ) : ignored ? (
        <CircleSlash
          size={13}
          color={colors.textMuted}
          accessibilityLabel={t('files.fileExplorerRow.ignored', 'Ignored by .gitignore')}
        />
      ) : null}
      {/* Files keep the disclosure's slot empty, so every letter sits on one edge. */}
      {result ? null : (
        <View style={styles.disclosureSlot}>
          {isDirectory ? (
            showsLoading ? (
              <ActivityIndicator size={16} color={colors.textMuted} />
            ) : (
              <DisclosureChevron expanded={isExpanded} collapsedDeg={0} expandedDeg={90}>
                <ChevronRight size={16} color={colors.textMuted} strokeWidth={2.2} />
              </DisclosureChevron>
            )
          ) : null}
        </View>
      )}
    </Pressable>
  )
}
