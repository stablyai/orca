import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, FlatList, Pressable, RefreshControl, Text, View } from 'react-native'
import { ArrowDownUp, ArrowUp, ChevronLeft, GitCommitHorizontal } from 'lucide-react-native'
import {
  MobileLoadErrorState,
  MobileOfflineState,
  MobileStateView
} from '../../components/feedback/MobileStateView'
import { NavBar } from '../../components/nav-bar/NavBar'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { spacing, typography, pressedStyle } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColorScheme, useMobileColors } from '../../theme/use-mobile-color-scheme'
import { translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useForceReconnect } from '../../transport/connection/host-client-hooks'
import { connectionRetryAction } from '../../transport/connection/connection-retry-action'
import type { SourceControlReviewBase } from '../../../../src/shared/source-control/decisions/source-control-base-ref-resolution'
import { resolveMobileBranchBaseRefs } from '../branches/mobile-branch-base-ref'
import {
  appendMobileGitHistoryPage,
  buildMobileCommitsListItems,
  buildMobileCommitsView,
  fetchMobileGitHistory,
  gitHistoryOpenKey,
  type MobileCommitsListItem,
  type MobileGitHistoryPages
} from './mobile-git-history'
import { resolveMobileHistoryScreenView } from './mobile-history-screen-state'
import type { MobileGitHistoryItem, MobileGitHistoryResult } from './git-history-reply-schema'
import { BranchBaseRow, renderCommitRow } from './MobileCommitListRows'
import { SectionHeader } from '../../components/list/ListGroup'
import { SheetPrimaryButton } from '../../components/sheets/SheetPrimaryButton'
import { MobileNextStepButtonBar } from '../panel/next-step-bar-frame'
import { takeReadWake, useUserOpenRead } from '../../query/user-open-intent'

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
  review?: SourceControlReviewBase | null
  busyAction?: string | null
  actionError?: string | null
  // The branch's remote step (Push, Force Push, Publish Branch or Sync) from the shared decision.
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

type Loaded = {
  pages: MobileGitHistoryPages
  baseRef: string | null
  review: SourceControlReviewBase | null
  nowMs: number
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
  review = null,
  busyAction = null,
  actionError = null,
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
  // Keep fetched pages, not formatted rows, so relative times follow a language switch.
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [reloadNonce, setReloadNonce] = useState(0)
  // A pushed page covers the hub's Refresh, and desktop-side commits move no status key, so the list pulls itself.
  const [pulling, setPulling] = useState(false)
  const [moreState, setMoreState] = useState<'idle' | 'loading' | 'error'>('idle')
  // Action failures render in Changes too; show them here only for actions started here.
  const [ranHere, setRanHere] = useState(false)
  const [pushBarHeight, setPushBarHeight] = useState(0)
  const generation = useRef(0)
  const retryReadRef = useRef(0)
  // Paging waits for a first-page reload: its skip would count pages that reload is replacing.
  const reloadingFirstPage = useRef(false)

  const items = useMemo(
    () =>
      loaded
        ? buildMobileCommitsListItems(buildMobileCommitsView(loaded.pages, loaded.nowMs, t), t)
        : null,
    [loaded, t]
  )

  useEffect(() => {
    if (!client || connState !== 'connected' || !worktreeId) {
      // Keep loaded rows visible through disconnection; a reload made offline is spent so the reconnect stays passive.
      retryReadRef.current = reloadNonce + refreshNonce
      return
    }
    const current = ++generation.current
    reloadingFirstPage.current = true
    // A noted open, Refresh or Retry; a reconnect, a moved HEAD or a shell remount stays passive.
    const wake = takeReadWake(
      retryReadRef,
      gitHistoryOpenKey(worktreeId),
      reloadNonce + refreshNonce
    )
    void (async () => {
      try {
        // The base PRs and rebases target; without one the host lists HEAD's whole history.
        // A failed lookup is a load failure; only a repo with no base gets HEAD's whole history.
        const readBaseRefs = () =>
          resolveMobileBranchBaseRefs(client, worktreeId, { compareAgainstUpstream: false, review })
        const readFrom = async (
          baseRef: string | null,
          fallback: string | null,
          mayWake?: boolean
        ): Promise<{ baseRef: string | null; result: MobileGitHistoryResult }> => {
          const result = await fetchMobileGitHistory(
            client,
            worktreeId,
            { baseRef, skip: 0 },
            mayWake
          )
          // The host lists no branch range for a base it lacks, such as a PR base never fetched.
          return !result.branch && fallback ? readFrom(fallback, null) : { baseRef, result }
        }
        const baseRefs = await readBaseRefs()
        let history = await readFrom(
          baseRefs.compareBaseRef,
          baseRefs.missingReviewBaseFallback,
          wake
        )
        // The passive base lookup was refused by the distro this read just started; ask once more.
        const started =
          wake && baseRefs.defaultBaseRefused ? await readBaseRefs().catch(() => null) : null
        if (started?.compareBaseRef) {
          history = await readFrom(started.compareBaseRef, started.missingReviewBaseFallback)
        }
        if (generation.current === current) {
          reloadingFirstPage.current = false
          setPulling(false)
          // Rows stay up through a refetch; only fresh history clears an earlier failure.
          setError(null)
          setMoreState('idle')
          setLoaded({
            pages: appendMobileGitHistoryPage(null, history.result),
            baseRef: history.baseRef,
            review,
            nowMs: Date.now()
          })
        }
      } catch (err) {
        if (generation.current === current) {
          reloadingFirstPage.current = false
          setPulling(false)
          setError(
            err instanceof Error
              ? err.message
              : translate('sourceControl.gitHistoryList.loadFailed', 'Failed to load history')
          )
        }
      }
    })()
    // A disconnect or reload retires this load and any page in flight, so a late failure cannot hide kept rows.
    return () => {
      generation.current += 1
      reloadingFirstPage.current = false
      setMoreState((prev) => (prev === 'loading' ? 'idle' : prev))
    }
  }, [client, connState, reloadNonce, refreshKey, refreshNonce, review, worktreeId])
  useUserOpenRead(
    gitHistoryOpenKey(worktreeId),
    client !== null && connState === 'connected' && worktreeId !== ''
  )

  // Scrolling pages on its own; after a failed page only the footer's Retry asks again.
  const loadMore = useCallback(
    (retry = false) => {
      if (
        !client ||
        connState !== 'connected' ||
        !loaded?.pages.hasMore ||
        moreState === 'loading' ||
        (moreState === 'error' && !retry) ||
        reloadingFirstPage.current
      ) {
        return
      }
      const current = generation.current
      setMoreState('loading')
      const { baseRef, pages } = loaded
      void (async () => {
        try {
          // The footer's Retry may start a stopped WSL distro; automatic reads stay passive.
          let result = await fetchMobileGitHistory(
            client,
            worktreeId,
            { baseRef, skip: pages.nextSkip },
            retry
          )
          if (generation.current !== current) {
            return
          }
          // The old offset describes a different range after the base moves.
          const baseMoved = pages.branch?.baseRef.revision !== result.branch?.baseRef.revision
          if (baseMoved) {
            result = await fetchMobileGitHistory(client, worktreeId, { baseRef, skip: 0 })
          }
          if (generation.current === current) {
            setMoreState('idle')
            setLoaded((prev) =>
              prev?.pages === pages
                ? { ...prev, pages: appendMobileGitHistoryPage(baseMoved ? null : pages, result) }
                : prev
            )
          }
        } catch {
          if (generation.current === current) {
            setMoreState('error')
          }
        }
      })()
    },
    [client, connState, loaded, moreState, worktreeId]
  )

  // Fetching cannot revive a parked reconnect loop; force reconnect and let connState reload.
  const retryAction = connectionRetryAction({
    hostId,
    needsReconnect: connState !== 'connected',
    forceReconnect,
    reload: () => setReloadNonce((n) => n + 1)
  })
  const retry =
    retryAction === null
      ? null
      : () => {
          setError(null)
          retryAction()
        }

  const runHere = useCallback((action: () => Promise<unknown>) => {
    setRanHere(true)
    void action().finally(() => setReloadNonce((n) => n + 1))
  }, [])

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
  const listBottom = push ? pushBarHeight : bottomInset
  let body
  if (view.kind === 'waiting') {
    body = <MobileOfflineState onReconnect={retry} bottomInset={bottomInset} />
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
                setPulling(true)
                setReloadNonce((n) => n + 1)
              }
            }}
            tintColor={colors.textSecondary}
            colors={[colors.textSecondary]}
          />
        }
        ListHeaderComponent={
          ranHere && actionError ? <Text style={styles.actionError}>{actionError}</Text> : undefined
        }
        ListFooterComponent={
          moreState === 'loading' ? (
            <ActivityIndicator style={styles.footer} size="small" color={colors.textSecondary} />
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
    )
  }

  return (
    <View style={styles.screen}>
      {header}
      {body}
      {push ? (
        <MobileNextStepButtonBar bottomInset={bottomInset} onHeightChange={setPushBarHeight}>
          <SheetPrimaryButton
            label={pushLabel ?? ''}
            icon={pushDirection === 'both' ? ArrowDownUp : ArrowUp}
            busy={pushBusy}
            disabled={pushDisabled || !connected}
            onPress={() => runHere(push)}
          />
        </MobileNextStepButtonBar>
      ) : null}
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
  actionError: {
    color: colors.statusRed,
    fontSize: typography.metaSize,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm
  },
  footer: { paddingVertical: spacing.lg, alignItems: 'center' },
  footerText: { color: colors.textSecondary, fontSize: typography.metaSize }
}))
