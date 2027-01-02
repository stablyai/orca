import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ScrollView, Text, View, type HostInstance } from 'react-native'
import { Bot, ListFilter, MessageCircle } from 'lucide-react-native'
import { spacing, type } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import {
  groupPRComments,
  getPRCommentGroupId,
  getPRCommentGroupRoot,
  type PRCommentGroup
} from '#shared/source-control/review-comments/pr-comment-groups'
import { isBotPRComment } from '#shared/source-control/review-comments/pr-comment-audience'
import { canAddRootComment } from './pr-comment-actions'
import { buildPRCommentsResolutionPrompt } from '#shared/source-control/review-comments/pr-comments-resolution-prompt'
import { useMobileLaunchAgentLabel } from '../../../../session/agent-launch/use-mobile-launch-agent-label'
import { useHostProtocolGates } from '../../../../components/host-connection/host-protocol-gates-context'
import { AgentLaunchNotice } from '../../../../agents/presentation/AgentLaunchNotice'
import { useNow } from '../../../../hooks/use-now'
import { ListOverKeyboard } from '../../../../components/motion/ListOverKeyboard'
import { MotionView } from '../../../../components/motion/css-transition'
import { useCommentBarDock } from './use-comment-bar-dock'
import { useBackClaim } from '../../../../navigation/use-back-claim'
import { NavBarButton } from '../../../../components/nav-bar/NavBarButton'
import { PullDownMenu } from '../../../../components/nav-bar/PullDownMenu'
import { OptionPager, useOptionPager } from '../../../../components/bottom-drawer/BottomDrawer'
import { SectionHeader } from '../../../../components/list/ListGroup'
import {
  MobileLoadErrorState,
  MobileStateView
} from '../../../../components/feedback/MobileStateView'
import { PrThreadRow, type PrAskToFix } from './PrThreadRow'
import { useIsFoldedComment } from './use-is-folded-comment'
import { usePrThreadActions } from './use-mobile-pr-comment-actions'
import { PrThreadScreen } from './PrThreadScreen'
import { PRCommentComposer } from './PRCommentComposer'
import { PrCommentRows } from './PrCommentRows'
import { useOwnPostsInView } from './use-own-posts-in-view'
import { useResolveInList } from './use-resolve-in-list'
import { PrSendingComments } from './PrSendingComments'
import { postsOnTheirWay } from './use-pending-pr-posts'
import { NotReady, ScreenFrame, type ScreenProps } from '../pr-tab-screen-frame'
import { livePrDetails, readyPrData } from '../use-mobile-pr-tab'
import { formatReviewNumber } from '../mobile-gitlab-mr-adapter'

type CommentsFilter = 'unresolved' | 'all'

export function PrCommentsScreen({ tab, onBack, bottomInset = 0, onOpenFile }: ScreenProps) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  // The tab keeps the PR it shows through reloads, so the open thread and typed comments stay with it.
  const data = readyPrData(tab)
  const details = livePrDetails(data?.details ?? null)
  const now = useNow(60_000)
  const groups = useMemo(() => groupPRComments(details?.comments ?? []), [details])
  const { commentActions } = tab
  const provider = data?.provider ?? tab.provider ?? 'github'
  const isPr = details?.item.type === 'pr'
  const rowActions = usePrThreadActions(
    isPr ? commentActions : undefined,
    data?.pr.prRepo,
    provider
  )
  const resolving = useResolveInList(rowActions, commentActions.ready, groups)
  const drawn = groups.map(resolving.drawn)
  const isFolded = useIsFoldedComment(drawn)
  const unresolved = groups.filter(isUnresolvedThread)
  const commentsUnavailable =
    details === null || (details.commentsLoaded === false && groups.length === 0)
  const openingFilter: CommentsFilter | null = commentsUnavailable
    ? null
    : unresolved.length > 0
      ? 'unresolved'
      : 'all'
  // The first comments to load settle the default; later updates leave the list being read alone.
  const [settledFilter, setSettledFilter] = useState(openingFilter)
  useLayoutEffect(() => {
    if (settledFilter === null && openingFilter !== null) {
      setSettledFilter(openingFilter)
    }
  }, [openingFilter, settledFilter])
  const defaultFilter = settledFilter ?? openingFilter ?? 'all'
  const [pickedFilter, setPickedFilter] = useState<CommentsFilter | null>(null)
  const filter = pickedFilter ?? defaultFilter
  const [hideBots, setHideBots] = useState(false)
  const [filterMenuOpen, setFilterMenuOpen] = useState(false)
  const filterRef = useRef<HostInstance>(null)
  const [showResolved, setShowResolved] = useState(false)
  const [resolvedPages, setResolvedPages] = useState(1)
  // A thread or comment pushes over the list like every drill-in; it keeps its id while it slides away.
  const threadPager = useOptionPager<'thread'>()
  const [openThreadId, setOpenThreadId] = useState<string | null>(null)
  const [focusReply, setFocusReply] = useState(false)
  const { barRef, barStyle, onBarLayout, listEnd, listOver } = useCommentBarDock(bottomInset)
  const [pages, setPages] = useState(1)
  const threadShown = threadPager.page !== null && openThreadId !== null
  // A failed refresh leaves no details: drop the thread before paint so the list's error and Retry show.
  const { forget } = threadPager
  useLayoutEffect(() => {
    if (details === null) {
      forget()
      setOpenThreadId(null)
    }
  }, [details, forget])
  const closeThread = () => threadPager.closeThen(() => setOpenThreadId(null))
  useBackClaim(
    threadShown
      ? () => {
          closeThread()
          return true
        }
      : null
  )
  const notBot = (group: PRCommentGroup) =>
    !hideBots || !isBotPRComment(getPRCommentGroupRoot(group), tab.botAuthorOverrides)
  const shownCount = groups.filter(notBot).length
  const shownUnresolvedCount = unresolved.filter(notBot).length
  const { scrollRef, isOwn, pendingRowRef } = useOwnPostsInView(commentActions.postedIds)
  // A comment just posted shows whatever the filter, or it would look unsent.
  const justPosted = (group: PRCommentGroup) =>
    isOwn(getPRCommentGroupRoot(group).id) && !isFolded(group)
  const inFilter = (group: PRCommentGroup) =>
    notBot(group) && (filter === 'unresolved' ? isUnresolvedThread(group) : !isFolded(group))
  const open = drawn
    .filter((group) => justPosted(group) || inFilter(group))
    // Unresolved threads lead; conversation comments follow in timeline order.
    .sort((a, b) => Number(isUnresolvedThread(b)) - Number(isUnresolvedThread(a)))
  const resolved = filter === 'all' ? drawn.filter(isFolded).filter(notBot) : []
  const sending = postsOnTheirWay(commentActions.pendingPosts, null, details?.comments)
  const isGitLab = provider === 'gitlab'
  const canComment = isPr && canAddRootComment(data?.pr.state ?? null)
  const { hostCapabilities } = useHostProtocolGates()
  const hasBotFindings = unresolved.some((group) =>
    isBotPRComment(getPRCommentGroupRoot(group), tab.botAuthorOverrides)
  )
  // A host too old to start agents offers no Ask; the footnote at the end says why.
  const canAsk = tab.triage.availability !== 'update-required'
  const askAgent = useMobileLaunchAgentLabel({
    client: tab.client,
    worktreeId: tab.worktreeId,
    hostCapabilities,
    actionId: 'resolveComments',
    enabled: hasBotFindings && canAsk
  })
  const askNotice = tab.triage.noticeFor('resolve-comments')
  // One bot finding per launch, through desktop's own Resolve comments prompt.
  const askToFix = (group: PRCommentGroup): PrAskToFix | undefined =>
    data && canAsk
      ? {
          label: askAgent
            ? t('pullRequest.screens.askToFix', 'Ask {{agent}} to fix', { agent: askAgent })
            : t('pullRequest.screens.askAiToFix', 'Ask AI to fix'),
          busy: tab.triage.isBusy('resolve-comments'),
          disabled: tab.triage.availability !== 'available',
          onPress: () =>
            void tab.triage.launch('resolve-comments', () =>
              buildPRCommentsResolutionPrompt({
                reviewKind: isGitLab ? 'MR' : 'PR',
                reviewNumber: data.pr.number,
                reviewTitle: data.pr.title,
                reviewUrl: data.pr.url,
                groups: [group]
              })
            )
        }
      : undefined
  const openThread =
    openThreadId === null
      ? null
      : (groups.find((group) => getPRCommentGroupId(group) === openThreadId) ?? null)
  const row = (group: PRCommentGroup) =>
    resolving.frame(
      group,
      <PrThreadRow
        group={group}
        actions={resolving.actionsFor(group)}
        botAuthorOverrides={tab.botAuthorOverrides}
        now={now}
        onOpenFile={onOpenFile}
        onOpenThread={(focus) => {
          setFocusReply(focus)
          setOpenThreadId(getPRCommentGroupId(group))
          threadPager.open('thread')
        }}
        askToFix={askToFix(group)}
      />
    )
  const pickFilter = (value: CommentsFilter) => {
    setPages(1)
    setPickedFilter(value)
  }
  const refLabel = data ? formatReviewNumber(provider, data.pr.number) : ''
  const subtitle = data
    ? filter === 'unresolved'
      ? isGitLab
        ? t(
            'pullRequest.screens.commentsSubtitleUnresolvedMr',
            '!{{number}} · {{count}} unresolved',
            {
              number: data.pr.number,
              count: shownUnresolvedCount
            }
          )
        : t(
            'pullRequest.screens.commentsSubtitleUnresolved',
            '#{{number}} · {{count}} unresolved',
            {
              number: data.pr.number,
              count: shownUnresolvedCount
            }
          )
      : isGitLab
        ? t('pullRequest.screens.commentsSubtitleAllMr', '!{{number}} · {{count}} in all', {
            number: data.pr.number,
            count: shownCount
          })
        : t('pullRequest.screens.commentsSubtitleAll', '#{{number}} · {{count}} in all', {
            number: data.pr.number,
            count: shownCount
          })
    : undefined

  const list = (
    <ScreenFrame
      title={t('pullRequest.commentsSection.title', 'Comments')}
      subtitle={details ? subtitle : data ? refLabel : undefined}
      onBack={onBack}
      provider={provider}
      trailing={
        <NavBarButton
          ref={filterRef}
          icon={ListFilter}
          // Lit whenever the list shows less or other than it opened with.
          active={hideBots || filter !== defaultFilter}
          onPress={() => setFilterMenuOpen(true)}
          accessibilityLabel={t('pullRequest.screens.filterComments', 'Filter comments')}
        />
      }
      footer={
        (canComment && data) || commentActions.error ? (
          // Outside the scroll view, so it lifts over the keyboard and a failed write shows even on an empty list.
          <MotionView ref={barRef} onLayout={onBarLayout} style={[styles.composerBar, barStyle]}>
            {commentActions.error ? <Text style={styles.error}>{commentActions.error}</Text> : null}
            {canComment && data ? (
              <PRCommentComposer
                key={commentActions.draftKey(null)}
                placeholder={
                  isGitLab
                    ? t('pullRequest.screens.commentOnMr', 'Comment on !{{number}}…', {
                        number: data.pr.number
                      })
                    : t('pullRequest.screens.commentOnPr', 'Comment on #{{number}}…', {
                        number: data.pr.number
                      })
                }
                submitLabel={t('pullRequest.commentsSection.comment', 'Comment')}
                submitting={commentActions.isRootBusy}
                draftKey={commentActions.draftKey(null)}
                onSubmit={commentActions.addRootComment}
                inline
              />
            ) : null}
          </MotionView>
        ) : null
      }
    >
      {!data ? (
        <NotReady tab={tab} />
      ) : data.details === null ? (
        <MobileStateView
          loading
          title={
            isGitLab
              ? t('components.prSidebar.loadingMr', 'Loading merge request…')
              : t('components.prSidebar.loading', 'Loading pull request…')
          }
        />
      ) : commentsUnavailable ? (
        <MobileLoadErrorState
          error={t(
            'pullRequest.commentsSection.commentsLoadFailedRetry',
            'Could not load comments.'
          )}
          onRetry={() => tab.refetch({ includeDetails: true, refresh: true })}
        />
      ) : open.length + resolved.length + sending.length === 0 ? (
        <MobileStateView
          icon={MessageCircle}
          title={
            filter === 'unresolved'
              ? t('pullRequest.screens.noUnresolved', 'No unresolved threads.')
              : t('pullRequest.commentsSection.noComments', 'No comments yet.')
          }
          action={
            filter === 'unresolved' && shownCount > 0
              ? {
                  label: t('pullRequest.screens.showAll', 'Show all'),
                  onPress: () => pickFilter('all')
                }
              : null
          }
        />
      ) : (
        <ListOverKeyboard {...listOver}>
          <ScrollView
            ref={scrollRef}
            contentContainerStyle={listEnd}
            keyboardShouldPersistTaps="handled"
            automaticallyAdjustKeyboardInsets
          >
            <PrCommentRows
              groups={open}
              row={row}
              pages={pages}
              onMore={() => setPages((value) => value + 1)}
              keep={justPosted}
            />
            <PrSendingComments posts={sending} now={now} rowRef={pendingRowRef} />
            {resolved.length > 0 ? (
              <View>
                <SectionHeader
                  title={t('pullRequest.screens.resolved', 'Resolved')}
                  count={resolved.length}
                  expanded={showResolved}
                  onToggle={() => setShowResolved((value) => !value)}
                />
                {showResolved ? (
                  <PrCommentRows
                    groups={resolved}
                    row={row}
                    pages={resolvedPages}
                    onMore={() => setResolvedPages((value) => value + 1)}
                  />
                ) : null}
              </View>
            ) : null}
            {hasBotFindings ? (
              <View style={styles.notice}>
                <AgentLaunchNotice
                  availability={tab.triage.availability}
                  success={askNotice.success}
                  error={askNotice.error}
                  warning={askNotice.warning}
                  hostUpdate={askNotice.hostUpdate}
                  undeliveredPrompt={askNotice.undeliveredPrompt}
                  opens={askNotice.opens}
                  errorStyle={canAsk ? styles.error : styles.footnote}
                />
              </View>
            ) : null}
          </ScrollView>
        </ListOverKeyboard>
      )}
      {/* Zero tall at the list's foot, so the toast stays clear of the comment box and the keyboard. */}
      <View>{resolving.toast}</View>
    </ScreenFrame>
  )

  return (
    <View style={styles.layer}>
      <OptionPager
        fill
        pager={threadPager}
        main={list}
        page={
          threadShown ? (
            <PrThreadScreen
              thread={openThread}
              actions={rowActions}
              error={commentActions.error}
              focusReply={focusReply}
              onOpenFile={onOpenFile}
              now={now}
              onBack={closeThread}
              bottomInset={bottomInset}
            />
          ) : null
        }
      />
      <PullDownMenu
        visible={filterMenuOpen}
        anchorRef={filterRef}
        onClose={() => setFilterMenuOpen(false)}
        groups={[
          [
            {
              label: t('pullRequest.screens.unresolved', 'Unresolved'),
              status: String(shownUnresolvedCount),
              checked: filter === 'unresolved',
              onPress: () => pickFilter('unresolved')
            },
            {
              label: t('pullRequest.screens.all', 'All'),
              status: String(shownCount),
              checked: filter === 'all',
              onPress: () => pickFilter('all')
            }
          ],
          [
            {
              label: t('pullRequest.screens.hideBots', 'Hide bots'),
              icon: Bot,
              checked: hideBots,
              onPress: () => setHideBots((value) => !value)
            }
          ]
        ]}
      />
    </View>
  )
}

function isUnresolvedThread(group: PRCommentGroup): boolean {
  return group.kind === 'thread' && group.root.isResolved !== true
}

const stylesSheet = themedStyleSheet((colors) => ({
  layer: { flex: 1 },
  error: { ...type.footnote, color: colors.statusRed },
  // A host that can't start agents: a quiet fact at the list's end, not an error.
  footnote: { ...type.footnote, color: colors.textMuted },
  notice: { paddingHorizontal: spacing.lg, paddingTop: spacing.md },
  composerBar: {
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    backgroundColor: colors.bgBase
  }
}))
