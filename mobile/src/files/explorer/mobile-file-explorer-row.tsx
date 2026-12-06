import { classifyMobileArtifact } from '../preview/mobile-artifact-kind'
import { playableMobileFileMediaMime } from '../media/mobile-file-media'
import { memo, useCallback, useLayoutEffect, useRef } from 'react'
import type { ListRenderItem } from 'react-native'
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
import { STATUS_LABELS } from '../../../../src/shared/git/status/git-status-labels'
import type { GitFileStatus } from '../../../../src/shared/git/status/git-status-types'
import { statusColor } from '../../source-control/changes/mobile-git-status'
import { DisclosureChevron } from '../../components/list/DisclosureChevron'
import type { DecorateFileRow } from './use-mobile-file-explorer-decorations'
import { triggerMediumImpact, triggerSelection } from '../../platform/haptics/haptics'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import type { MobilePalette } from '../../theme/mobile-theme'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import {
  DIRECTORY_PAGE_SIZE,
  type FileExplorerRow,
  type FolderPagingNode,
  isMarkdownPath,
  type TreeNode
} from './file-tree'
import type { FolderPagingStatus } from './use-mobile-file-explorer-paging'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { canPreviewMobileFileRow } from '../preview/mobile-file-preview-navigation'
import { TailClippedText } from '../../components/list/TailClippedText'
import { MiddleCutFileName } from '../../components/text/MiddleCutFileName'
import { MobileFileExplorerUploadRow } from './mobile-file-explorer-upload-row'
import { Spinner } from '../../ui/components/Progress'
import { Text } from '../../ui/components/Text'
import { Icon } from '../../ui/icon'
import { MotionSurface, Pressable, View } from '../../ui/primitives'
import { pressFillStyle } from '../../ui/press'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import {
  EXPLORER_ROW_CLASS,
  ExplorerInlineError,
  ExplorerRowLeadingSpace,
  ExplorerRowTile,
  explorerNameStyle
} from './mobile-file-explorer-row-parts'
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
  onRetryDirectory: (relativePath: string) => void
  onToggleDirectory: (relativePath: string) => void
  onOpenActions: (node: TreeNode) => void
  pagingStatus: FolderPagingStatus | undefined
  onShowMore: (relativePath: string) => void
}

// The screen margin, and one step in per folder level.
const ROW_INSET = 16
const INDENT_PER_LEVEL = 16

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
    onRetryDirectory,
    onToggleDirectory,
    onShowMore
  } = shared
  return useCallback(
    ({ item }) => (
      <MobileFileExplorerRow
        item={item}
        maximumIndentation={maximumIndentation}
        isExpanded={item.kind === 'directory' && expanded.has(item.relativePath)}
        decorate={decorate}
        onPreviewFile={onPreviewFile}
        onRetryDirectory={onRetryDirectory}
        onToggleDirectory={onToggleDirectory}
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
      onPreviewFile,
      onRetryDirectory,
      onShowMore,
      onToggleDirectory,
      openActions
    ]
  )
}

const MobileFileExplorerRow = memo(function MobileFileExplorerRow(props: Props) {
  const t = useMobileTranslation()
  const {
    item,
    maximumIndentation,
    isExpanded,
    decorate,
    onPreviewFile,
    onRetryDirectory,
    onToggleDirectory,
    onOpenActions,
    pagingStatus,
    onShowMore
  } = props
  const paddingLeft = ROW_INSET + Math.min(item.depth * INDENT_PER_LEVEL, maximumIndentation)

  if (item.kind === 'loading') {
    return (
      <View className={EXPLORER_ROW_CLASS} style={{ paddingLeft }}>
        <ExplorerRowLeadingSpace>
          <Spinner />
        </ExplorerRowLeadingSpace>
        <Text variant="footnote" tone="muted">
          {t('files.fileExplorerRow.loading', 'Loading…')}
        </Text>
      </View>
    )
  }

  if (item.kind === 'error') {
    return (
      <ExplorerInlineError
        paddingLeft={paddingLeft}
        message={
          item.message || t('files.fileExplorerRow.loadFolderFailed', 'Unable to load folder')
        }
        retryPath={item.relativePath}
        onRetry={() => onRetryDirectory(item.relativePath)}
      />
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
        onToggleDirectory={onToggleDirectory}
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
  const t = useMobileTranslation()
  const colors = useUiColors()
  const locale = intlLocaleFor(useMobileUiLocale())
  const { item, paddingLeft, status, onShowMore } = props
  const counts = {
    loaded: formatCount(item.loaded, locale),
    total: formatCount(item.total, locale)
  }
  const busy = status === 'loading'

  if (status === 'failed') {
    return (
      <ExplorerInlineError
        paddingLeft={paddingLeft}
        message={t('files.fileExplorerRow.loadFolderFailed', 'Unable to load folder')}
        retryPath={item.relativePath}
        onRetry={() => onShowMore(item.relativePath)}
      />
    )
  }

  return (
    <Pressable disabled={busy} onPress={() => onShowMore(item.relativePath)}>
      {({ pressed }) => (
        <MotionSurface
          className={EXPLORER_ROW_CLASS}
          style={{ paddingLeft, ...pressFillStyle(pressed && !busy, colors.fillPressed) }}
        >
          <ExplorerRowLeadingSpace>{busy ? <Spinner /> : null}</ExplorerRowLeadingSpace>
          <Text tone="brand" numberOfLines={1} className="min-w-0 flex-1">
            {busy
              ? t('files.fileExplorerRow.loading', 'Loading…')
              : t('files.fileExplorerRow.showMore', 'Show {{rows}} more', {
                  rows: formatCount(Math.min(DIRECTORY_PAGE_SIZE, item.total - item.loaded), locale)
                })}
          </Text>
          <Text variant="caption" tone="muted">
            {t('files.fileExplorerRow.loadedOfTotal', '{{loaded}} of {{total}}', counts)}
          </Text>
        </MotionSurface>
      )}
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

function treeRowIcon(item: TreeNode) {
  if (item.kind === 'directory') {
    return Folder
  }
  if (item.isSymlink) {
    return Link
  }
  if (item.kind === 'text') {
    return isMarkdownPath(item.relativePath) ? FileText : File
  }
  if (classifyMobileArtifact(item.relativePath) === 'image') {
    return ImageIcon
  }
  return playableMobileFileMediaMime(item.relativePath)?.startsWith('video/') === true ? Film : File
}

function TreeRow(props: {
  item: TreeNode
  paddingLeft: number
  isExpanded: boolean
  decorate: DecorateFileRow
  onPreviewFile: (relativePath: string, displayName: string) => void
  onToggleDirectory: (relativePath: string) => void
  onOpenActions: (node: TreeNode) => void
}) {
  const t = useMobileTranslation()
  const colors = useUiColors()
  const domainColors = useMobileColors()
  const locale = intlLocaleFor(useMobileUiLocale())
  const {
    item,
    paddingLeft,
    isExpanded,
    decorate,
    onPreviewFile,
    onToggleDirectory,
    onOpenActions
  } = props
  const isDirectory = item.kind === 'directory'
  const { status, ignored } = decorate(item.relativePath, isDirectory)
  const previewable =
    item.kind !== 'directory' &&
    canPreviewMobileFileRow({ kind: item.kind, relativePath: item.relativePath })
  const disabled = item.kind === 'binary' && !previewable
  // A search result sits flush left with its folder under the name; tree rows indent instead.
  const result = item.folder !== undefined
  const nameColor = disabled ? colors.faintForeground : colors.foreground

  return (
    <Pressable
      // Unpreviewable files still long-press for their actions, so the row stays enabled.
      accessibilityState={{ disabled, expanded: isDirectory ? isExpanded : undefined }}
      onLongPress={() => {
        triggerMediumImpact()
        onOpenActions(item)
      }}
      delayLongPress={400}
      onPress={() => {
        if (isDirectory) {
          // Expanding a folder toggles in place; opening a file navigates and stays quiet.
          triggerSelection()
          onToggleDirectory(item.relativePath)
        } else if (!disabled) {
          onPreviewFile(item.relativePath, item.name)
        }
      }}
      accessibilityLabel={
        isDirectory
          ? t('files.fileExplorerRow.openFolder', 'Open folder {{name}}', { name: item.name })
          : disabled
            ? t('files.fileExplorerRow.fileUnavailable', '{{name}} unavailable on mobile', {
                name: item.name
              })
            : t('files.fileExplorerRow.previewFile', 'Preview file {{name}}', { name: item.name })
      }
    >
      {({ pressed }) => (
        <MotionSurface
          className={EXPLORER_ROW_CLASS}
          style={{
            paddingLeft: result ? ROW_INSET : paddingLeft,
            ...pressFillStyle(pressed && !disabled, colors.fillPressed)
          }}
        >
          <ExplorerRowTile icon={treeRowIcon(item)} colors={colors} disabled={disabled} />
          <View className="min-w-0 flex-1">
            <MiddleCutFileName
              name={item.name}
              // Desktop sets ignored names in italics as well as dimming them.
              style={explorerNameStyle(result ? 'headline' : 'body', nameColor, ignored)}
            />
            {result && item.folder ? (
              <TailClippedText
                style={explorerNameStyle(
                  'subhead',
                  disabled ? colors.faintForeground : colors.mutedForeground
                )}
              >
                {item.folder}
              </TailClippedText>
            ) : null}
          </View>
          {item.entryCount !== undefined ? (
            <Text variant="caption" tone="muted">
              {formatCount(item.entryCount, locale)}
            </Text>
          ) : null}
          {status ? (
            // Same letter badge as the Source Control rows, in the git decoration colours.
            <Text
              variant="mono"
              weight="bold"
              tone="inherit"
              style={{ color: treeStatusColor(status, domainColors) }}
            >
              {STATUS_LABELS[status]}
            </Text>
          ) : ignored ? (
            <View
              accessible
              accessibilityLabel={t('files.fileExplorerRow.ignored', 'Ignored by .gitignore')}
            >
              <Icon icon={CircleSlash} size={16} color={colors.mutedForeground} />
            </View>
          ) : null}
          {/* Files keep the disclosure's slot empty, so every letter sits on one edge. */}
          {result ? null : (
            <View className="w-5 items-center">
              {isDirectory ? (
                <DisclosureChevron expanded={isExpanded} collapsedDeg={0} expandedDeg={90}>
                  <Icon icon={ChevronRight} size={20} color={colors.faintForeground} />
                </DisclosureChevron>
              ) : null}
            </View>
          )}
        </MotionSurface>
      )}
    </Pressable>
  )
}
