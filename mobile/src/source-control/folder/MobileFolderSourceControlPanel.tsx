import { useCallback, useState } from 'react'
import { useFocusEffect } from 'expo-router'
import { GitBranch } from 'lucide-react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { MobileLoadErrorState, MobileOfflineState } from '../../components/feedback/MobileStateView'
import { connectionRetryAction } from '../../transport/connection/connection-retry-action'
import { useForceReconnect } from '../../transport/connection/host-client-hooks'
import { OptionPager, useOptionPager } from '../../components/bottom-drawer/BottomDrawer'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useBackClaim } from '../../navigation/use-back-claim'
import { useWorkspaceRouteHandoff } from '../../navigation/workspace-route-handoff'
import { WorkspaceExecutionScope } from '../../navigation/workspace-route'
import { ScrollView, View } from '../../ui/primitives'
import { EmptyState } from '../../ui/components/EmptyState'
import { ListSection } from '../../ui/components/ListSection'
import { Spinner } from '../../ui/components/Progress'
import type { FolderListRow } from './mobile-folder-attached-worktrees'
import { getWorktreeRowIdentity } from '../../worktree/row-presentation/worktree-host-row-identity'
import { MobileSourceControlHeader } from '../panel/MobileSourceControlHeader'
import { MobileSourceControlPanel } from '../MobileSourceControlPanel'
import { MobileFolderEmptyState } from './MobileFolderEmptyState'
import { useFolderCreateFlow } from './use-folder-create-flow'
import { MobileFolderWorktreeRow } from './MobileFolderWorktreeRow'
import { useOptionalHostProtocolGates } from '../../components/host-connection/host-protocol-gates-context'
import { useMobileFolderAttachedWorktrees } from './use-mobile-folder-attached-worktrees'

const NO_CAPABILITIES: readonly string[] = []
// Room under the last card.
const LIST_END_SPACE = 16

type Props = {
  hostId: string
  folderWorktreeId: string
  name: string
  embedded: boolean
  onRequestClose?: () => void
}

/** A folder workspace's Source Control: one row per attached worktree, each opening that worktree's own Source Control in place. */
export function MobileFolderSourceControlPanel({
  hostId,
  folderWorktreeId,
  name,
  embedded,
  onRequestClose
}: Props) {
  const t = useMobileTranslation()
  const router = useWorkspaceRouteHandoff()
  const insets = useSafeAreaInsets()
  const pager = useOptionPager<string>()
  const [opened, setOpened] = useState<FolderListRow | null>(null)
  const pageOpen = pager.page !== null
  // A covered screen stops observing, as the single-worktree screen does, and so does the list under an open child.
  const [focused, setFocused] = useState(true)
  useFocusEffect(
    useCallback(() => {
      setFocused(true)
      return () => setFocused(false)
    }, [])
  )
  const observing = focused && !pageOpen
  const { folder, worktrees, desktopCapabilities, serverHosts, connState, loadError, refetch } =
    useMobileFolderAttachedWorktrees(hostId, folderWorktreeId, observing)
  // In a server's scope these are the server's own; otherwise the desktop's.
  const folderHostGates = useOptionalHostProtocolGates()
  const forceReconnect = useForceReconnect()
  const [refreshers] = useState(() => new Set<() => void>())
  const createFlow = useFolderCreateFlow({
    hostId,
    folderWorktreeId,
    executionHost: folder?.hostId?.startsWith('runtime:') ? folder.hostId : undefined,
    desktopCapabilities,
    members: worktrees,
    observing,
    refetch,
    bottomInset: insets.bottom
  })
  // Rows and repositories under a create form wait; the folder's members stay live so creates still reconcile.
  const statusObserving = observing && !createFlow.covered
  const refresh = () => {
    refetch()
    for (const refreshNow of refreshers) {
      refreshNow()
    }
  }
  useBackClaim(
    pageOpen
      ? () => {
          pager.close()
          return true
        }
      : null
  )
  const openPage = pager.open
  const open = useCallback(
    (worktree: FolderListRow) => {
      setOpened(worktree)
      openPage(getWorktreeRowIdentity(worktree))
    },
    [openPage]
  )
  const onClose = onRequestClose ?? (() => router.back())

  const header = (
    <MobileSourceControlHeader
      grouped
      embedded={embedded}
      worktreeLabel={folder?.displayName || name}
      ioBusy={false}
      refreshing={false}
      onBack={() => router.back()}
      onClose={onClose}
      onRefresh={refresh}
    />
  )
  const retry = connectionRetryAction({
    hostId,
    needsReconnect: connState !== 'connected',
    forceReconnect,
    reload: refetch
  })
  const body =
    // A connection still coming up shows loading; offline is for one that dropped or was refused.
    folder === undefined && (connState === 'disconnected' || connState === 'auth-failed') ? (
      <MobileOfflineState onReconnect={retry} />
    ) : folder === undefined && loadError ? (
      <MobileLoadErrorState error={loadError} onRetry={retry} />
    ) : folder === undefined ? (
      <View className="flex-1 items-center justify-center">
        <Spinner label={t('sourceControl.panel.loading', 'Loading changes…')} />
      </View>
    ) : folder === null ? (
      <EmptyState
        icon={GitBranch}
        title={t('sourceControl.panel.unavailableTitle', 'Source Control Unavailable')}
      />
    ) : worktrees.length === 0 ? (
      <MobileFolderEmptyState
        hostId={hostId}
        folder={folder}
        desktopCapabilities={desktopCapabilities}
        folderHostCapabilities={folderHostGates?.hostCapabilities ?? NO_CAPABILITIES}
        observing={statusObserving}
        refreshers={refreshers}
        onCreate={(repo, target, client, createName) =>
          void createFlow.onCreate(repo, target, client, createName)
        }
        bottomInset={insets.bottom}
      />
    ) : (
      // One row per attached worktree in an inset-grouped card.
      <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + LIST_END_SPACE }}>
        <ListSection first>
          {worktrees.map((worktree) => (
            <MobileFolderWorktreeRow
              key={getWorktreeRowIdentity(worktree)}
              hostId={hostId}
              desktopCapabilities={desktopCapabilities}
              worktree={worktree}
              unreachable={
                serverHosts.find((server) => server.hostId === worktree.hostId)?.relay ===
                'update-needed'
              }
              subscribed={statusObserving}
              refreshers={refreshers}
              onOpen={open}
            />
          ))}
        </ListSection>
      </ScrollView>
    )
  const main = (
    <View className="flex-1 bg-background-grouped">
      {embedded ? header : <SafeAreaView edges={['top']}>{header}</SafeAreaView>}
      {/* Every state shares the grouped page the card sits on. */}
      <View className="flex-1">{body}</View>
      {createFlow.toastElement}
      {createFlow.composerElement}
    </View>
  )
  return (
    <OptionPager
      fill
      pager={pager}
      main={main}
      page={
        pageOpen && opened ? (
          // The worktree's own Source Control, on its own server when the desktop relays one.
          <WorkspaceExecutionScope
            hostId={hostId}
            executionHost={opened.hostId?.startsWith('runtime:') ? opened.hostId : undefined}
          >
            <MobileSourceControlPanel
              key={getWorktreeRowIdentity(opened)}
              hostId={hostId}
              worktreeId={opened.worktreeId}
              name={opened.displayName || opened.repo}
              embedded={embedded}
              backInPlace={{
                onPress: pager.close,
                label: t('sourceControl.folder.backToFolder', 'Back to folder')
              }}
              onRequestClose={onRequestClose}
            />
          </WorkspaceExecutionScope>
        ) : null
      }
    />
  )
}
