import { memo, useCallback, useMemo, useState } from 'react'
import { FlatList, Pressable, Text, View } from 'react-native'
import { Presence } from '../../components/motion/AutoHeight'
import { RefreshControl } from '../../components/list/RefreshControl'
import { ArrowDownUp, ArrowUp, ChevronLeft, GitCommitHorizontal } from 'lucide-react-native'
import { MobileLoadErrorState, MobileStateView } from '../../components/feedback/MobileStateView'
import { RouteOfflineBanner } from '../../components/host-connection/RouteOfflineBanner'
import { MobileOfflineState } from '../../components/host-connection/MobileOfflineState'
import { NavBar } from '../../components/nav-bar/NavBar'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { RailMainAction } from '../../components/nav-bar/RailMainAction'
import { useNavRail } from '../../layout/nav-rail'
import { spacing, typography, pressedStyle } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColorScheme, useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useForceReconnect } from '../../transport/connection/host-client-hooks'
import { connectionRetryAction } from '../../transport/connection/connection-retry-action'
import type { SourceControlReviewBase } from '#shared/source-control/decisions/source-control-base-ref-resolution'
import {
  buildMobileCommitsListItems,
  buildMobileCommitsView,
  type MobileCommitsListItem
} from './mobile-git-history'
import { resolveMobileHistoryScreenView } from './mobile-history-screen-state'
import type { MobileGitHistoryItem } from './git-history-reply-schema'
import { BranchBaseRow, renderCommitRow } from './MobileCommitListRows'
import { SectionHeader } from '../../components/list/ListGroup'
import { usePressOnce } from '../../components/bottom-drawer/second-tap-guard'
import { SheetPrimaryButton } from '../../components/sheets/SheetPrimaryButton'
import { SourceControlErrorText } from '../changes/SourceControlErrorText'
import { MobileNextStepButtonBar } from '../panel/next-step-bar-frame'
import { useMobileGitHistoryPages } from './use-mobile-git-history-pages'
import { WaitSpinner } from '../../components/feedback/WaitSpinner'
import { LoadedContent } from '../../components/motion/LoadedContent'

export type MobileGitHistoryListProps = {
  client: RpcClient | null
  connState: ConnectionState
  worktreeId: string
  // Retry must revive a parked reconnect loop.
  hostId: string
  bottomInset: number
  refreshNonce?: number
  // Changes when the branch head or its upstream counts move, from either tab or the desktop.
  refreshKey?: string
  branchName?: string
  /** The full ref, or the commit a detached HEAD is on. */
  checkout?: string
  /** The commit that checkout is at. */
  head?: string | null
  review?: SourceControlReviewBase | null
  busyAction?: string | null
  actionError?: string | null
  // The branch's remote step (Push, Force Push, Publish Branch or Sync) from the shared decision.
  pushId?: string
  pushLabel?: string
  pushDirection?: 'up' | 'both'
  pushDisabled?: boolean
  pushBusy?: boolean
  // Both reload the list once they settle.
  onPush?: () => Promise<unknown>
  onUpdateBranch?: (baseRef: string) => Promise<unknown>
  // Set when shown as a pushed page, which draws its own back bar.
  onBack?: () => void
  onOpenCommit?: (commit: MobileGitHistoryItem) => void
}

// Memoize the hidden, mounted history list so commit-message keystrokes do not reconcile its FlatList.
export const MobileGitHistoryList = memo(function MobileGitHistoryList({
  client,
  connState,
  worktreeId,
  hostId,
  bottomInset,
  refreshNonce = 0,
  refreshKey = '',
  branchName,
  checkout = '',
  head = null,
  review = null,
  busyAction = null,
  actionError = null,
  pushId,
  pushLabel,
  pushDirection = 'up',
  pushDisabled = false,
  pushBusy = false,
  onPush,
  onUpdateBranch,
  onBack,
  onOpenCommit
}: MobileGitHistoryListProps) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const colorScheme = useMobileColorScheme()
  const t = useMobileTranslation()
  const forceReconnect = useForceReconnect()
  // Action failures render in Changes too; show them here only for actions started here.
  const [ranHere, setRanHere] = useState(false)
  const [pushBarHeight, setPushBarHeight] = useState(0)
  const { loaded, error, pulling, moreState, loadMore, reload, pull, clearError } =
    useMobileGitHistoryPages({
      hostId,
      client,
      connState,
      worktreeId,
      checkout,
      head,
      review,
      refreshKey,
      refreshNonce
    })

  const items = useMemo(
    () => (loaded ? buildMobileCommitsListItems(buildMobileCommitsView(loaded.pages, t), t) : null),
    [loaded, t]
  )

  // Fetching cannot revive a parked reconnect loop; force reconnect and let connState reload.
  const retryAction = connectionRetryAction({
    hostId,
    needsReconnect: connState !== 'connected',
    forceReconnect,
    reload
  })
  const retry = () => {
    clearError()
    retryAction()
  }

  // Force Push can take the place of Push, and another branch's the place of either.
  const pushKey = `${branchName}:${pushId}`
  const once = usePressOnce(pushKey)
  const inRail = useNavRail()
  const runHere = useCallback(
    (action: () => Promise<unknown>) => {
      setRanHere(true)
      void action().finally(reload)
    },
    [reload]
  )

  const openCommit = useCallback(
    (id: string) => {
      const item = loaded?.pages.items.find((candidate) => candidate.id === id)
      if (item) {
        onOpenCommit?.(item)
      }
    },
    [loaded, onOpenCommit]
  )

  const connected = client !== null && connState === 'connected'
  const busy = busyAction !== null
  // Rows outlive a branch switch; the review's base they were loaded with does not.
  const updateBaseRef = loaded?.review === review ? loaded.baseRef : null

  const renderItem = useCallback(
    ({ item }: { item: MobileCommitsListItem }) => {
      if (item.kind === 'section') {
        return <SectionHeader title={item.title} />
      }
      if (item.kind === 'base') {
        return (
          <BranchBaseRow
            item={item}
            update={
              item.behind > 0 && item.canUpdateFromBase && onUpdateBranch && updateBaseRef
                ? {
                    busy: busyAction === 'rebase',
                    disabled: busy || !connected,
                    onPress: () => runHere(() => onUpdateBranch(updateBaseRef))
                  }
                : null
            }
          />
        )
      }
      return renderCommitRow(item, openCommit, colorScheme)
    },
    [busy, busyAction, colorScheme, connected, onUpdateBranch, openCommit, runHere, updateBaseRef]
  )

  const header = onBack ? (
    <NavBar
      leading={
        <NavBarButton
          icon={ChevronLeft}
          onPress={onBack}
          accessibilityLabel={t('sourceControl.commits.back', 'Back to source control')}
        />
      }
      title={t('sourceControl.commits.title', 'Commits')}
      subtitle={branchName}
    />
  ) : null

  const view = resolveMobileHistoryScreenView({ connected, rows: items, error })
  // The branch's next step sits in the same bottom bar as on Changes, while there is something to push.
  const push =
    view.kind === 'rows' && onPush && pushLabel && hasUnpushedSection(items) ? onPush : null
  const pushAction = push && {
    label: pushLabel ?? '',
    icon: pushDirection === 'both' ? ArrowDownUp : ArrowUp,
    busy: pushBusy,
    disabled: pushDisabled || !connected,
    onPress: once(() => runHere(push))
  }
  const listBottom = push && !inRail ? pushBarHeight : bottomInset
  let body
  if (view.kind === 'waiting') {
    body = <MobileOfflineState bottomInset={bottomInset} />
  } else if (view.kind === 'error') {
    body = <MobileLoadErrorState error={view.message} onRetry={retry} bottomInset={bottomInset} />
  } else if (view.kind === 'loading') {
    body = (
      <MobileStateView
        loading
        title={t('sourceControl.gitHistoryList.loading', 'Loading commits…')}
        bottomInset={bottomInset}
      />
    )
  } else if (view.kind === 'empty') {
    body = (
      <MobileStateView
        icon={GitCommitHorizontal}
        title={t('sourceControl.gitHistoryList.noCommits', 'No commits.')}
        bottomInset={bottomInset}
      />
    )
  } else {
    body = (
      <LoadedContent fill>
        <FlatList
          data={view.rows}
          extraData={colorScheme}
          renderItem={renderItem}
          keyExtractor={(row) => row.key}
          onEndReached={() => loadMore()}
          onEndReachedThreshold={0.5}
          refreshControl={
            <RefreshControl
              // A pull that a disconnect retired settles with the reconnect load; offline it shows nothing.
              refreshing={pulling && connected}
              onRefresh={() => {
                if (connected) {
                  pull()
                }
              }}
              tintColor={colors.textSecondary}
              colors={[colors.textSecondary]}
            />
          }
          ListHeaderComponent={
            <Presence>
              {ranHere && actionError ? (
                <View style={styles.actionError}>
                  <SourceControlErrorText
                    error={actionError}
                    onClose={() => setRanHere(false)}
                    style={styles.actionErrorText}
                  />
                </View>
              ) : null}
            </Presence>
          }
          ListFooterComponent={
            moreState === 'loading' ? (
              <WaitSpinner style={styles.footer} />
            ) : moreState === 'error' ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => loadMore(true)}
                style={({ pressed }) => [styles.footer, pressed && pressedStyle]}
              >
                <Text style={styles.footerText}>
                  {t('sourceControl.commits.loadMoreFailed', 'Retry loading commits')}
                </Text>
              </Pressable>
            ) : undefined
          }
          contentContainerStyle={{ paddingBottom: spacing.lg + listBottom }}
        />
      </LoadedContent>
    )
  }

  return (
    <View style={styles.screen}>
      {header}
      <RouteOfflineBanner
        hasData={view.kind === 'rows' || view.kind === 'empty'}
        asOf={loaded?.readAt}
      />
      {body}
      {!pushAction ? null : inRail ? (
        <RailMainAction key={pushKey} {...pushAction} />
      ) : (
        <MobileNextStepButtonBar bottomInset={bottomInset} onHeightChange={setPushBarHeight}>
          <SheetPrimaryButton key={pushKey} {...pushAction} />
        </MobileNextStepButtonBar>
      )}
    </View>
  )
})

// "Not pushed" is always the first item when there is one, so this never walks the history.
function hasUnpushedSection(items: MobileCommitsListItem[] | null): boolean {
  const first = items?.[0]
  return first?.kind === 'section' && first.push
}

const stylesSheet = themedStyleSheet((colors) => ({
  screen: { flex: 1 },
  actionError: { paddingHorizontal: spacing.lg, paddingTop: spacing.sm },
  actionErrorText: { color: colors.statusRed, fontSize: typography.metaSize },
  footer: { paddingVertical: spacing.lg, alignItems: 'center' },
  footerText: { color: colors.textSecondary, fontSize: typography.metaSize }
}))
