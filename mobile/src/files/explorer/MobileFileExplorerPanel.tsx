import { useMemo, useRef, useState, type RefObject } from 'react'
import { Animated as ScrollAnimated, FlatList, View } from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { ChevronLeft, FolderOpen, X } from 'lucide-react-native'
import { useWorkspaceExecutionHost } from '../../navigation/workspace-execution-host'
import { useWorkspaceRouteHandoff } from '../../navigation/workspace-route-handoff'
import { hostScreenState } from '../../query/host-query-screen-state'
import {
  useHostScreenConnection,
  useHostConnectionInputs
} from '../../transport/connection/client-context-connection-metrics'
import { useForceReconnect } from '../../transport/connection/host-client-hooks'
import { HostRouteNoticeBanner } from '../../components/host-connection/HostRouteNoticeBanner'
import { useWorkspaceClient } from '../../worktree/execution-hosts/use-workspace-client'
import { connectionRetryAction } from '../../transport/connection/connection-retry-action'
import { getWorktreeLabel } from '../../worktree/row-presentation/worktree-label'
import type { FileExplorerRow } from './file-tree'
import { FileTreeCell, FileTreeMotion } from './FileTreeMotion'
import { useOpenFolders } from './use-open-folders'
import { useFolderListings } from './use-folder-listings'
import { useFileRowOpening } from './use-file-row-opening'
import { spacing } from '../../theme/mobile-theme'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { fileExplorerStylesSheet } from './mobile-file-explorer-styles'
import { useMobileFileExplorerRows } from './mobile-file-explorer-rows'
import { useFileExplorerRowRenderer } from './mobile-file-explorer-row'
import { useMobileFileExplorerActions } from './use-mobile-file-explorer-actions'
import { useMobileFileExplorerDecorations } from './use-mobile-file-explorer-decorations'
import { useMobileNativeChatFileSearch } from '../../session/native-chat/composer/attachments/use-mobile-native-chat-file-search'
import { useRefreshHint } from '../../query/refresh-hint'
import { useRouteCapability } from '../../worktree/execution-hosts/use-route-capability'
import { MOBILE_FILE_CONTENT_SEARCH_RUNTIME_CAPABILITY } from '#shared/file-access/mobile-file-content-search'
import {
  MobileLoadErrorState,
  MobileNoMatchState,
  MobileStateView
} from '../../components/feedback/MobileStateView'
import { RouteOfflineBanner } from '../../components/host-connection/RouteOfflineBanner'
import { MobileOfflineState } from '../../components/host-connection/MobileOfflineState'
import { SearchScroll } from '../../components/list/SearchScroll'
import type { ScrollableList } from '../../components/list/list-place'
import { BottomSearchBar } from '../../components/nav-bar/BottomSearchBar'
import { NavBar, type NavBarScrollProps } from '../../components/nav-bar/NavBar'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { dragDismissesKeyboard } from '../../platform/keyboard/drag-dismisses-keyboard'
import { useThemedStyles } from '../../theme/themed-styles'
import { LoadedContent } from '../../components/motion/LoadedContent'

// The most the host's search returns, best first.
const SEARCH_RESULT_LIMIT = 32
const ROW_HEIGHT = 48
// Rows drawn at once so a kept scroll has somewhere to be; past it, the list fills in as it is measured.
const MAX_RESTORED_ROWS = 150
const NO_FOLDERS: readonly { relativePath: string }[] = []

export function MobileFileExplorerPanel(props: {
  hostId: string
  worktreeId: string
  name?: string
  embedded?: boolean
  /** Inside a panel that names it already (a bot's Files tab): no bar of its own. */
  headerless?: boolean
  onRequestClose?: () => void
  /** Drives an enclosing header's scroll hairline when embedded headerless; `list` is the list its ref holds. */
  scrollProps?: NavBarScrollProps
  list?: RefObject<ScrollableList | null>
}) {
  const styles = useThemedStyles(fileExplorerStylesSheet)
  const colors = useMobileColors()
  const reduceMotion = useReduceMotion()
  const t = useMobileTranslation()
  const { hostId, worktreeId, name, embedded, headerless, onRequestClose, scrollProps } = props
  const router = useWorkspaceRouteHandoff()
  const executionHost = useWorkspaceExecutionHost()
  const { client, state: connState, pairedHostState } = useWorkspaceClient(hostId)
  const forceReconnect = useForceReconnect()
  const connectionInputs = useHostConnectionInputs(hostId)
  const scope = JSON.stringify([hostId, executionHost, worktreeId])
  const exec = executionHost ?? 'local'
  const target = useMemo(() => ({ exec, worktree: worktreeId }), [exec, worktreeId])
  const openFolders = useOpenFolders(scope)
  const { place, expanded, setExpanded } = openFolders
  const ownList = useRef<FlatList<FileExplorerRow>>(null)
  const [panelWidth, setPanelWidth] = useState(0)
  const [filterBarHeight, setFilterBarHeight] = useState(0)
  const insets = useSafeAreaInsets()
  const worktreeLabel = getWorktreeLabel(name, worktreeId, t)

  const host = { hostId, client }
  const {
    rootQuery,
    rootListed,
    folders,
    listedAt,
    directoryCache,
    refreshDirectory,
    retryDirectory,
    readAhead,
    symlinks,
    folderPaging,
    showMore
  } = useFolderListings({
    scope,
    hostId,
    client,
    connState,
    target,
    openFolders
  })
  const rootRead = rootQuery.data

  const search = useMobileNativeChatFileSearch({
    client,
    worktreeId,
    limit: SEARCH_RESULT_LIMIT
  })
  const searchesContents = useRouteCapability(MOBILE_FILE_CONTENT_SEARCH_RUNTIME_CAPABILITY)
  const explorerRows = useMobileFileExplorerRows({
    scope,
    directoryCache,
    expanded,
    setExpanded,
    loadDirectory: refreshDirectory,
    search,
    contentSearch: searchesContents ? { client, worktreeId } : null,
    connected: connState === 'connected'
  })
  const { filter, setFilter, filtering, rows, searchPending, contentPending, onToggleDirectory } =
    explorerRows
  const refreshing = useRefreshHint(searchPending || contentPending)
  const decorate = useMobileFileExplorerDecorations({
    host,
    target,
    enabled: rootListed,
    directoryCache,
    rows,
    openFolders: filtering ? NO_FOLDERS : folders
  })

  const { previewFile, toggleDirectory, openSymlink } = useFileRowOpening({
    hostId,
    worktreeId,
    worktreeName: name,
    router,
    embedded,
    onRequestClose,
    expanded,
    filtering,
    onToggleDirectory,
    symlinks
  })
  const { openRowActions, rootMenuButton, newEntry, overlays } = useMobileFileExplorerActions({
    hostId,
    client,
    scope,
    target,
    rootListed,
    headerless: headerless === true,
    setExpanded,
    onPathMoved: symlinks.onSymlinkPathMoved,
    previewFile
  })

  const renderItem = useFileExplorerRowRenderer({
    maximumIndentation: Math.max(0, panelWidth / 3 - spacing.lg),
    expanded,
    decorate,
    onPreviewFile: previewFile,
    onOpenSymlink: openSymlink,
    onRetryDirectory: retryDirectory,
    onToggleDirectory: toggleDirectory,
    onPressDirectory: readAhead,
    onOpenActions: openRowActions,
    folderPaging,
    onShowMore: showMore
  })

  const headerBar = (
    <NavBar
      leading={
        embedded ? (
          <NavBarButton
            icon={X}
            onPress={() => onRequestClose?.()}
            accessibilityLabel={t('files.fileExplorerPanel.closeFiles', 'Close files')}
          />
        ) : (
          <NavBarButton
            icon={ChevronLeft}
            onPress={() => router.back()}
            accessibilityLabel={t('files.fileExplorerPanel.backToSession', 'Back to session')}
          />
        )
      }
      title={t('files.fileExplorerPanel.title', 'Files')}
      create={rootMenuButton}
      refreshing={refreshing}
      subtitle={worktreeLabel}
    />
  )

  // Revive the parked transport while disconnected (#5049); the connected edge then refetches the root.
  const rootRetry = connectionRetryAction({
    hostId,
    needsReconnect: connState !== 'connected',
    forceReconnect,
    reload: () => void rootQuery.refetch()
  })
  // Cached rows paint before the client attaches.
  const rootScreen =
    client || rootRead
      ? hostScreenState(
          { data: rootRead, error: rootQuery.error, isFetching: rootQuery.isFetching },
          connState
        )
      : 'empty-connecting'
  const { waiting } = useHostScreenConnection(
    pairedHostState,
    connectionInputs,
    t,
    rootScreen === 'data' ? undefined : hostId
  )
  const treeReady = rootScreen === 'data' && (rows.length > 0 || filtering)
  const listProps = {
    data: rows,
    renderItem,
    // Inside the list, so it stays mounted and comes back to its place.
    ListEmptyComponent:
      searchPending || contentPending ? (
        <MobileStateView loading title={t('files.fileExplorerPanel.searching', 'Searching…')} />
      ) : (
        <MobileNoMatchState message={explorerRows.incompleteNotice} onClear={() => setFilter('')} />
      ),
    ListFooterComponent:
      explorerRows.incompleteNotice && rows.length > 0 ? (
        <HostRouteNoticeBanner message={explorerRows.incompleteNotice} />
      ) : undefined,
    keyExtractor: (item: (typeof rows)[number]) => item.id,
    CellRendererComponent: FileTreeCell,
    windowSize: 7,
    initialNumToRender: Math.min(MAX_RESTORED_ROWS, 20 + Math.ceil(place.scrollTop / ROW_HEIGHT)),
    maxToRenderPerBatch: 16,
    contentContainerStyle: [
      styles.listContent,
      treeReady && { flexGrow: 1, paddingBottom: spacing.sm + filterBarHeight }
    ],
    style: styles.list,
    keyboardShouldPersistTaps: 'handled' as const,
    ...dragDismissesKeyboard()
  }
  const body =
    rootScreen !== 'data' && connState !== 'connected' && !waiting ? (
      <MobileOfflineState />
    ) : rootScreen === 'empty-error' ? (
      <MobileLoadErrorState
        error={
          rootQuery.error?.message ||
          t('files.fileExplorerPanel.loadFailed', 'Unable to load files')
        }
        onRetry={rootRetry}
      />
    ) : rootScreen !== 'data' ? (
      <MobileStateView loading title={t('files.fileExplorerPanel.loading', 'Loading files…')} />
    ) : rows.length === 0 && !filtering ? (
      <MobileStateView
        icon={FolderOpen}
        title={t('files.fileExplorerPanel.emptyState', 'No files found')}
        action={newEntry.stateAction}
      />
    ) : (
      <LoadedContent fill>
        <FileTreeMotion
          key={scope}
          scope={scope}
          rows={rows}
          tree={!filtering}
          reduceMotion={reduceMotion}
          surface={headerless ? colors.sheetSurface : colors.bgBase}
        >
          {scrollProps ? (
            <ScrollAnimated.FlatList {...scrollProps} {...listProps} />
          ) : (
            <FlatList ref={ownList} {...listProps} />
          )}
        </FileTreeMotion>
      </LoadedContent>
    )

  // The embedded dock owns insets and layout; only the full-screen variant needs SafeAreaView and header chrome.
  return (
    <View
      style={[styles.container, headerless && styles.onSheet]}
      onLayout={({ nativeEvent }) => setPanelWidth(nativeEvent.layout.width)}
    >
      {headerless ? null : embedded ? (
        <View style={styles.header}>{headerBar}</View>
      ) : (
        <SafeAreaView style={styles.header} edges={['top']}>
          {headerBar}
        </SafeAreaView>
      )}
      <RouteOfflineBanner hasData={rootListed} asOf={listedAt} />
      {body}
      <SearchScroll query={filter} list={props.list ?? ownList} />
      {treeReady ? (
        <BottomSearchBar
          value={filter}
          onChangeText={setFilter}
          placeholder={t('files.fileExplorerPanel.searchPlaceholder', 'Search files')}
          // Headerless, a bot's Items page holds it and has already kept clear of the home indicator.
          bottomInset={headerless ? 0 : insets.bottom}
          inSheet={headerless}
          onCoveredHeightChange={setFilterBarHeight}
          primary={newEntry.searchBarButton}
        />
      ) : null}
      {overlays(treeReady ? filterBarHeight : insets.bottom)}
    </View>
  )
}
