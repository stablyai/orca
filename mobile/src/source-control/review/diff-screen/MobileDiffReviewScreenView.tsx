import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { View, type LayoutChangeEvent } from 'react-native'
import type { useMobileDiffReviewController } from '../use-mobile-diff-review-controller'
import { useNavRail } from '../../../layout/nav-rail'
import { useResponsiveLayout } from '../../../layout/responsive-layout'
import { mobileStatusReadError } from '../../changes/mobile-status-read-error'
import { SourceControlErrorText } from '../../changes/SourceControlErrorText'
import { MobileDiffReviewBody } from './MobileDiffReviewBody'
import {
  useMobilePrCommentActions,
  usePrThreadActions
} from '../pull-request/comments/use-mobile-pr-comment-actions'
import { PrThreadScreen } from '../pull-request/comments/PrThreadScreen'
import { useNow } from '../../../hooks/use-now'
import { useBackClaim } from '../../../navigation/use-back-claim'
import {
  OptionPager,
  useOptionPager,
  type OptionPagerControls
} from '../../../components/bottom-drawer/BottomDrawer'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { RouteOfflineBanner } from '../../../components/host-connection/RouteOfflineBanner'
import { Presence } from '../../../components/motion/AutoHeight'
import { MobileStateButton } from '../../../components/feedback/MobileStateView'
import { MobileDiffReviewDrawers } from './MobileDiffReviewDrawers'
import { MobileDiffReviewFileSummary } from './MobileDiffReviewFileSummary'
import { MobileDiffReviewFooter } from './MobileDiffReviewFooter'
import { MobileDiffReviewHeader } from './MobileDiffReviewHeader'
import { MobileDiffReviewRailActions, MobileDiffReviewRailButtons } from './MobileDiffReviewRail'
import { useMobileDiffReviewOverflowActions } from './use-mobile-diff-review-overflow-actions'
import { useMobileDiffReviewSteps } from './use-mobile-diff-review-steps'
import { MobilePRSidebar } from '../pull-request/MobilePRSidebar'
import { RightDrawer } from '../../../components/right-drawer/RightDrawer'
import {
  mobilePrSidebarStylesSheet,
  PR_SIDEBAR_DOCK_WIDTH
} from '../pull-request/mobile-pr-sidebar-styles'
import {
  canDockPrSidebar,
  resolvePresentationMode,
  shouldShowTrigger
} from '../pull-request/mobile-pr-sidebar-presentation'
import { mobileDiffReviewPositionLabel } from '../diff-state/mobile-diff-review-screen-model'
import { scopeForTargetArea } from '../diff-state/mobile-diff-review-positioning'
import { getRuntimePathBasename } from '../../../../../src/shared/file-access/cross-platform-path'
import { mobileDiffReviewStylesSheet } from './mobile-diff-review-screen-styles'
import { useThemedStyles } from '../../../theme/themed-styles'
import type { HostConnectionInputs } from '../../../transport/connection/client-context-connection-metrics'

type Props = {
  controller: ReturnType<typeof useMobileDiffReviewController>
  hostConnection: HostConnectionInputs
  onBack: () => void
}

export function MobileDiffReviewScreenView({ controller, hostConnection, onBack }: Props) {
  const styles = useThemedStyles(mobileDiffReviewStylesSheet)
  const mobilePrSidebarStyles = useThemedStyles(mobilePrSidebarStylesSheet)
  const t = useMobileTranslation()
  const { isWideLayout } = useResponsiveLayout()
  const insets = useSafeAreaInsets()
  const [contentRowWidth, setContentRowWidth] = useState(0)
  const canDockSidebar = canDockPrSidebar({
    isWideLayout,
    availableWidth: contentRowWidth,
    dockWidth: PR_SIDEBAR_DOCK_WIDTH
  })
  const presentationMode = resolvePresentationMode(isWideLayout, canDockSidebar)
  // A docked sidebar needs no menu entry; phones reach the pull request from ⋯.
  const overflowActions = useMobileDiffReviewOverflowActions(controller, {
    showPullRequest: shouldShowTrigger({
      isGithubRepo: controller.prSidebarIsSupportedRepo,
      isWideLayout,
      canDock: presentationMode === 'inline'
    }),
    isGitLab: controller.prSidebarProvider === 'gitlab'
  })
  const item = controller.currentItem
  const steps = useMobileDiffReviewSteps(controller)
  const inRail = useNavRail()
  const partialBranchError =
    controller.filter === 'all' && item && controller.screenState.kind === 'ready'
      ? controller.screenState.branchError
      : undefined
  // Files listed from an earlier read stay up, so Git's message shows here as in Changes.
  const staleReadError =
    controller.filter !== 'branch' && item && controller.screenState.kind === 'ready'
      ? mobileStatusReadError(controller.screenState.status)
      : undefined
  const github = controller.github
  const threadCommentActions = useMobilePrCommentActions({
    hostId: controller.hostId,
    client: controller.client,
    connState: controller.connState,
    worktreeId: controller.worktreeId,
    prNumber: github?.prNumber ?? 0,
    prRepo: github?.prRepo ?? null,
    queries: controller.prQueries
  })
  const threadActions = usePrThreadActions(
    github ? threadCommentActions : undefined,
    github?.prRepo
  )
  // The tap named the file, so its title never waits for the review.
  const { openingTarget } = controller
  const named =
    item ?? (openingTarget && { ...openingTarget, scope: scopeForTargetArea(openingTarget.area) })
  const place = item && {
    position: controller.currentIndex + 1,
    count: controller.filteredQueue.length
  }
  const position =
    named &&
    // The side strip counts the files between its own arrows.
    mobileDiffReviewPositionLabel({ item: named, place: inRail ? null : place }, t)
  // A thread's Reply or row opens it over the diff, as the Comments page does.
  const threadPager = useOptionPager<'thread'>()
  const [openThread, setOpenThread] = useState<{ id: string; focusReply: boolean } | null>(null)
  const now = useNow(60_000, openThread !== null)
  const closeThread = () => threadPager.closeThen(() => setOpenThread(null))
  useBackClaim(
    threadPager.page
      ? () => {
          closeThread()
          return true
        }
      : null
  )
  const shownThread =
    openThread === null
      ? null
      : // The PR's threads, not the inline ones: a moved local head hides those but not the thread.
        ([...(github?.threadsByPath.values() ?? [])]
          .flatMap((byLine) => [...byLine.values()].flat())
          .find((thread) => thread.threadId === openThread.id) ?? null)
  // Dock review sidebar only when wide; otherwise showPRSidebar toggles RightDrawer overlay.
  const showInlineDock = presentationMode === 'inline' && controller.prSidebarIsSupportedRepo
  // The pull request's drawer covers the page, not the side strip beside it.
  const drawerOpen =
    presentationMode === 'overlay' &&
    controller.showPRSidebar &&
    controller.prSidebarIsSupportedRepo
  const railSteps = inRail && !drawerOpen ? steps : null
  const gitStatus = controller.screenState.kind === 'ready' ? controller.screenState.status : null

  // Load docked PR data on visibility; overlay loads on trigger press.
  const prSidebarKind = controller.prSidebarState.kind
  const loadPRSidebar = controller.refetchPRSidebar
  useEffect(() => {
    if (showInlineDock && prSidebarKind === 'hidden') {
      loadPRSidebar()
    }
  }, [showInlineDock, prSidebarKind, loadPRSidebar])

  const handleContentRowLayout = useCallback((event: LayoutChangeEvent) => {
    const width = Math.round(event.nativeEvent.layout.width)
    setContentRowWidth((prev) => (prev === width ? prev : width))
  }, [])

  return (
    <ThreadPages
      pager={threadPager}
      thread={
        openThread && (
          <PrThreadScreen
            thread={shownThread}
            actions={threadActions}
            error={threadCommentActions.error}
            focusReply={openThread.focusReply}
            now={now}
            onBack={closeThread}
            backLabel={t('components.diffReviewScreen.backToDiff', 'Back to diff')}
            bottomInset={insets.bottom}
          />
        )
      }
    >
      <SafeAreaView style={styles.safeArea} edges={['top']}>
        <MobileDiffReviewHeader
          actions={overflowActions}
          fileName={named ? getRuntimePathBasename(named.filePath) : null}
          subtitle={position?.detail ?? ''}
          subtitleLead={position?.folder}
          onBack={onBack}
          onOpenFiles={() => item && controller.openSheet({ kind: 'files' })}
          railButtons={
            railSteps && place ? (
              <MobileDiffReviewRailButtons
                steps={railSteps}
                place={place}
                actions={overflowActions}
                unsentNotes={controller.unsentComments.length}
              />
            ) : null
          }
        />
        <RouteOfflineBanner
          hasData={item !== null || controller.screenState.kind === 'ready'}
          asOf={controller.readAt}
          resizesOnce
        />
        <View style={{ flex: 1, flexDirection: 'row' }} onLayout={handleContentRowLayout}>
          {/* Keep diff layout full; wide sidebar and diff scroll independently. */}
          <View style={{ flex: 1, minWidth: 0 }}>
            {item ? (
              <MobileDiffReviewFileSummary
                fileNotes={controller.fileNotes}
                item={item}
                staleCommentIds={controller.staleCommentIds}
                onEditNote={controller.openEditComposer}
                onToggleViewed={(target) => void controller.toggleItemViewed(target)}
                hiddenThreadCount={controller.hiddenThreadCount}
              />
            ) : null}
            {/* Each source keeps its own line, so a newer thread failure is never hidden behind older feedback. */}
            {threadCommentActions.error ? (
              <View style={styles.actionError}>
                <SourceControlErrorText
                  error={threadCommentActions.error}
                  style={styles.actionErrorText}
                />
              </View>
            ) : null}
            <Presence>
              {controller.stagingError ? (
                <View style={styles.actionError}>
                  <SourceControlErrorText
                    error={controller.stagingError}
                    lead={controller.stagingErrorLead}
                    onClose={controller.closeStagingError}
                    style={styles.actionErrorText}
                  />
                </View>
              ) : null}
            </Presence>
            <Presence>
              {controller.actionError ? (
                <View style={styles.actionError}>
                  <SourceControlErrorText
                    error={controller.actionError}
                    onClose={controller.closeActionError}
                    style={styles.actionErrorText}
                  />
                </View>
              ) : null}
            </Presence>
            {staleReadError ? (
              <View style={styles.actionError}>
                <SourceControlErrorText error={staleReadError} style={styles.actionErrorText} />
              </View>
            ) : null}
            {partialBranchError ? (
              <View style={styles.actionError}>
                <SourceControlErrorText error={partialBranchError} style={styles.actionErrorText} />
                {controller.connState === 'connected' ? (
                  <MobileStateButton
                    inRow
                    label={t('common.retry', 'Retry')}
                    onPress={controller.retryAction}
                  />
                ) : null}
              </View>
            ) : null}
            <MobileDiffReviewBody
              client={controller.client}
              commentsByLine={controller.commentsByLine}
              currentItem={item}
              diffState={controller.diffState}
              filteredCount={controller.filteredQueue.length}
              screenState={controller.screenState}
              staleCommentIds={controller.staleCommentIds}
              threadsByLine={controller.threadsByLine}
              threadActions={threadActions}
              selectedRange={controller.lineSelection}
              onSelectLines={controller.selectLines}
              onOpenThread={(id, focusReply) => {
                setOpenThread({ id, focusReply })
                threadPager.open('thread')
              }}
              scrollToLine={controller.scrollToLine}
              onScrolledToLine={controller.clearScrollToLine}
              onEditNote={controller.openEditComposer}
              onRetry={controller.retryAction}
              offline={controller.connState !== 'connected'}
              filter={controller.filter}
              onBack={onBack}
            />
            {railSteps ? <MobileDiffReviewRailActions steps={railSteps} /> : null}
            {steps && !inRail ? <MobileDiffReviewFooter steps={steps} /> : null}
          </View>
          {showInlineDock ? (
            <View style={mobilePrSidebarStyles.dockColumn}>
              <MobilePRSidebar
                provider={controller.prSidebarProvider === 'gitlab' ? 'gitlab' : 'github'}
                state={controller.prSidebarState}
                onRetry={controller.retryPRSidebar}
                refetch={controller.refetchPRSidebar}
                rereadSlices={controller.rereadPRSlices}
                hostId={controller.hostId}
                queries={controller.prQueries}
                client={controller.client}
                connState={controller.connState}
                worktreeId={controller.worktreeId}
                hostConnection={hostConnection}
                gitBranch={controller.prSidebarBranch}
                gitStatus={gitStatus}
                headSha={controller.prSidebarHeadSha}
                bottomInset={insets.bottom}
                workspaceLabel={controller.worktreeLabel}
              />
            </View>
          ) : null}
        </View>
        <MobileDiffReviewDrawers controller={controller} />
        {presentationMode === 'overlay' ? (
          <RightDrawer visible={drawerOpen} onClose={() => controller.setShowPRSidebar(false)}>
            <MobilePRSidebar
              provider={controller.prSidebarProvider === 'gitlab' ? 'gitlab' : 'github'}
              state={controller.prSidebarState}
              onRetry={controller.retryPRSidebar}
              refetch={controller.refetchPRSidebar}
              rereadSlices={controller.rereadPRSlices}
              hostId={controller.hostId}
              queries={controller.prQueries}
              client={controller.client}
              connState={controller.connState}
              worktreeId={controller.worktreeId}
              hostConnection={hostConnection}
              gitBranch={controller.prSidebarBranch}
              gitStatus={gitStatus}
              headSha={controller.prSidebarHeadSha}
              workspaceLabel={controller.worktreeLabel}
            />
          </RightDrawer>
        ) : null}
      </SafeAreaView>
    </ThreadPages>
  )
}

/** The diff, with the thread opened from it pushed over it. */
function ThreadPages({
  pager,
  thread,
  children
}: {
  pager: OptionPagerControls<'thread'>
  thread: ReactNode
  children: ReactNode
}) {
  return <OptionPager fill pager={pager} main={children} page={pager.page && thread} />
}
