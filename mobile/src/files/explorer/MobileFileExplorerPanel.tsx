import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { Animated as ScrollAnimated, FlatList, View } from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { ChevronLeft, FolderOpen, X } from 'lucide-react-native'
import { useQueryClient } from '@tanstack/react-query'
import { useWorkspaceExecutionHost } from '../../navigation/workspace-execution-host'
import { useWorkspaceRouteHandoff } from '../../navigation/workspace-route-handoff'
import { prefetchHostQuery, useHostQueries, useHostQuery } from '../../query/host-query'
import { hostQueryKey, hostScopeKey } from '../../query/host-query-key'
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
import type {
  DirectoryCache,
  DirectoryState,
  FileExplorerRow,
  ToggleDirectory,
  TreeNode
} from './file-tree'
import { FileTreeCell, FileTreeMotion } from './FileTreeMotion'
import { useOpenFolders } from './use-open-folders'
import { spacing } from '../../theme/mobile-theme'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { ROOT_DIRECTORY } from './file-directory-storage'
import { fileDirectoryQuery, type DirectoryRead } from './mobile-file-explorer-operations'
import {
  directoryState,
  folderPathOf,
  folderState,
  oldestRead,
  pickFolderReads,
  shownFolders,
  useListingsVersion
} from './mobile-file-explorer-directory-cache'
import {
  useMobileFileExplorerSymlinks,
  withOpenedSymlinkDirectories
} from './use-mobile-file-explorer-symlinks'
import { fileExplorerStylesSheet } from './mobile-file-explorer-styles'
import { useMobileFileExplorerRows } from './mobile-file-explorer-rows'
import { useFileExplorerRowRenderer } from './mobile-file-explorer-row'
import { useMobileFileExplorerActions } from './use-mobile-file-explorer-actions'
import { useMobileFileExplorerPaging } from './use-mobile-file-explorer-paging'
import { innerRepoOpenKey } from './mobile-inner-repo-status-query'
import { useMobileFileExplorerDecorations } from './use-mobile-file-explorer-decorations'
import { useMobileNativeChatFileSearch } from '../../session/native-chat/composer/attachments/use-mobile-native-chat-file-search'
import { useRefreshHint } from '../../query/refresh-hint'
import { noteUserOpen } from '../../query/user-open-intent'
import { useRouteCapability } from '../../worktree/execution-hosts/use-route-capability'
import { MOBILE_FILE_CONTENT_SEARCH_RUNTIME_CAPABILITY } from '#shared/file-access/mobile-file-content-search'
import { navigateToMobileFilePreview } from '../preview/mobile-file-preview-navigation'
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
import { recomputeOn } from '../../hooks/recompute-on'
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
  const queryClient = useQueryClient()
  const scope = JSON.stringify([hostId, executionHost, worktreeId])
  const exec = executionHost ?? 'local'
  const target = useMemo(() => ({ exec, worktree: worktreeId }), [exec, worktreeId])
  const { place, expanded, setExpanded } = useOpenFolders(scope)
  const ownList = useRef<FlatList<FileExplorerRow>>(null)
  const [panelWidth, setPanelWidth] = useState(0)
  const [filterBarHeight, setFilterBarHeight] = useState(0)
  const insets = useSafeAreaInsets()
  const worktreeLabel = getWorktreeLabel(name, worktreeId, t)

  const host = { hostId, client }
  const rootQuery = useHostQuery(fileDirectoryQuery, host, target, ROOT_DIRECTORY)
  const rootRead = rootQuery.data
  const rootListed = rootRead !== undefined
  const folders = useMemo(() => (rootListed ? shownFolders(expanded) : []), [expanded, rootListed])
  const folderReads = useHostQueries(fileDirectoryQuery, host, target, folders, pickFolderReads)

  const listedAt = useMemo(
    () =>
      connState === 'connected'
        ? null
        : oldestRead(
            queryClient,
            [ROOT_DIRECTORY, ...folders].map((folder) =>
              hostQueryKey(hostId, fileDirectoryQuery.family, target, folder)
            )
          ),
    [connState, folders, hostId, queryClient, target]
  )

  const refreshDirectory = useCallback(
    (relativePath: string) =>
      queryClient.refetchQueries({
        queryKey: hostQueryKey(hostId, fileDirectoryQuery.family, target, { relativePath }),
        exact: true
      }),
    [hostId, queryClient, target]
  )
  const {
    openedSymlinkDirs,
    openSymlink,
    toggleDirectoryWithSymlinkRevalidation,
    cancelPendingSymlink,
    onSymlinkPathMoved
  } = useMobileFileExplorerSymlinks({
    scope,
    openedLinks: place.openedLinks,
    client,
    connState,
    worktreeId,
    setExpanded,
    refreshDirectory
  })

  const { folderPaging, showMore } = useMobileFileExplorerPaging({
    scope,
    hostId,
    client,
    target
  })
  const listingsKey = useMemo(
    () => [...hostScopeKey(hostId), fileDirectoryQuery.family, target],
    [hostId, target]
  )
  const listingsVersion = useListingsVersion(queryClient, listingsKey)

  const directoryCache = useMemo(
    () =>
      recomputeOn([listingsVersion, rootRead], (): DirectoryCache => {
        // Closed folders and earlier visits stay in the cache, so reopening one shows its rows at once.
        const cached = queryClient.getQueriesData<DirectoryRead>({ queryKey: listingsKey })
        const withOpenedLinks = (relativePath: string, state: DirectoryState): DirectoryState => {
          const entries = withOpenedSymlinkDirectories(
            state.entries,
            relativePath,
            openedSymlinkDirs
          )
          return entries === state.entries ? state : { ...state, entries }
        }
        // fromEntries keeps a folder named __proto__ an own key; assignment would set the prototype.
        return Object.fromEntries([
          ...cached.flatMap(([key, data]): [string, DirectoryState][] => {
            const relativePath = folderPathOf(key)
            return relativePath !== undefined && data
              ? [[relativePath, withOpenedLinks(relativePath, directoryState(data))]]
              : []
          }),
          ...folders.map(({ relativePath }, index): [string, DirectoryState] => [
            relativePath,
            withOpenedLinks(relativePath, folderState(folderReads[index], connState, t))
          ])
        ])
      }),
    // listingsVersion and rootRead mark cache writes that getQueriesData reads but nothing here observes.
    [
      connState,
      folderReads,
      folders,
      listingsKey,
      listingsVersion,
      openedSymlinkDirs,
      queryClient,
      rootRead,
      t
    ]
  )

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

  const retryDirectory = useCallback(
    (relativePath: string) => {
      if (connState !== 'connected' && hostId) {
        // The connected edge refetches every folder on screen.
        void forceReconnect(hostId)
        return
      }
      void refreshDirectory(relativePath)
    },
    [connState, forceReconnect, hostId, refreshDirectory]
  )

  const previewFile = useCallback(
    (relativePath: string, displayName: string, at?: { line: number; column: number }) => {
      cancelPendingSymlink()
      navigateToMobileFilePreview(
        router,
        {
          hostId,
          worktreeId,
          relativePath,
          name: displayName,
          worktreeName: name,
          ...(at ? { line: String(at.line), column: String(at.column) } : {})
        },
        { embedded, onRequestClose }
      )
    },
    [cancelPendingSymlink, embedded, hostId, name, onRequestClose, router, worktreeId]
  )
  const symlinkHandlersRef = useRef({ filtering, onToggleDirectory, previewFile })
  useEffect(() => {
    symlinkHandlersRef.current = { filtering, onToggleDirectory, previewFile }
  }, [filtering, onToggleDirectory, previewFile])
  const handleToggleDirectory = useCallback<ToggleDirectory>(
    (relativePath, folderChain) => {
      const opened = folderChain ?? [relativePath]
      if (!expanded.has(opened[0])) {
        opened.forEach((path) => noteUserOpen(innerRepoOpenKey(worktreeId, path)))
      }
      toggleDirectoryWithSymlinkRevalidation(
        relativePath,
        expanded,
        symlinkHandlersRef,
        folderChain
      )
    },
    [expanded, toggleDirectoryWithSymlinkRevalidation, worktreeId]
  )
  const { openRowActions, rootMenuButton, newEntry, overlays } = useMobileFileExplorerActions({
    hostId,
    client,
    scope,
    target,
    rootListed,
    headerless: headerless === true,
    setExpanded,
    onPathMoved: onSymlinkPathMoved,
    previewFile
  })

  const handleOpenSymlink = useCallback(
    (node: TreeNode) => openSymlink(node, symlinkHandlersRef),
    [openSymlink]
  )

  const readAhead = useCallback(
    (relativePath: string) => {
      if (client && connState === 'connected') {
        void prefetchHostQuery(queryClient, fileDirectoryQuery, { hostId, client }, target, {
          relativePath
        })
      }
    },
    [client, connState, hostId, queryClient, target]
  )

  const renderItem = useFileExplorerRowRenderer({
    maximumIndentation: Math.max(0, panelWidth / 3 - spacing.lg),
    expanded,
    decorate,
    onPreviewFile: previewFile,
    onOpenSymlink: handleOpenSymlink,
    onRetryDirectory: retryDirectory,
    onToggleDirectory: handleToggleDirectory,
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
