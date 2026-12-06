import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { HostInstance } from 'react-native'
import { Bot, ListFilter, MessageCircle } from 'lucide-react-native'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import {
  groupPRComments,
  getPRCommentGroupId,
  getPRCommentGroupRoot,
  type PRCommentGroup
} from '../../../../../../src/shared/source-control/review-comments/pr-comment-groups'
import { isBotPRComment } from '../../../../../../src/shared/source-control/review-comments/pr-comment-audience'
import { canAddRootComment } from './pr-comment-actions'
import { buildPRCommentsResolutionPrompt } from '../../../../../../src/shared/source-control/review-comments/pr-comments-resolution-prompt'
import { useMobileLaunchAgentLabel } from '../../../../session/agent-launch/use-mobile-launch-agent-label'
import { useHostProtocolGates } from '../../../../components/host-connection/host-protocol-gates-context'
import { AgentLaunchNotice } from '../../../../agents/presentation/AgentLaunchNotice'
import { useNow } from '../../../../hooks/use-now'
import { useKeyboardOcclusion } from '../../../../platform/keyboard/keyboard-occlusion'
import { useBackClaim } from '../../../../navigation/use-back-claim'
import { OptionPager, useOptionPager } from '../../../../components/bottom-drawer/BottomDrawer'
import { SectionHeader } from '../../../../components/list/ListGroup'
import { MobileLoadErrorState } from '../../../../components/feedback/MobileStateView'
import { ScrollView, View } from '../../../../ui/primitives'
import { Text } from '../../../../ui/components/Text'
import { Button } from '../../../../ui/components/Button'
import { EmptyState } from '../../../../ui/components/EmptyState'
import { IconButton } from '../../../../ui/components/IconButton'
import { Menu } from '../../../../ui/components/Menu'
import { Spinner } from '../../../../ui/components/Progress'
import { textStyles } from '../../../../ui/theme/tokens'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import { PrThreadRow, type PrAskToFix } from './PrThreadRow'
import { usePrThreadActions } from './use-mobile-pr-comment-actions'
import { PrThreadScreen } from './PrThreadScreen'
import { PRCommentComposer } from './PRCommentComposer'
import { NotReady, ScreenFrame, type ScreenProps } from '../pr-tab-screen-frame'
import { livePrDetails, readyPrData } from '../use-mobile-pr-tab'
import { visibleWithOverflow } from '../../../../../../src/shared/list-overflow'

type CommentsFilter = 'unresolved' | 'all'
// Each row parses Markdown; page so a long timeline cannot stall the JS thread.
const COMMENT_PAGE = 12
// Paper's toolbar padding under the composer: 8 over the keyboard, at least 12 above the home indicator.
const BAR_BOTTOM_KEYBOARD = 8
const BAR_BOTTOM = 12
// Room under the last comment.
const LIST_END_SPACE = 16

export function PrCommentsScreen({ tab, onBack, bottomInset = 0, onOpenFile }: ScreenProps) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  // The tab keeps the PR it shows through reloads, so the open thread and typed comments stay with it.
  const data = readyPrData(tab)
  const details = livePrDetails(data?.details ?? null)
  const now = useNow(60_000)
  const groups = useMemo(() => groupPRComments(details?.comments ?? []), [details])
  const unresolved = groups.filter(isUnresolvedThread)
  const [defaultFilter] = useState<CommentsFilter>(() =>
    unresolved.length > 0 ? 'unresolved' : 'all'
  )
  const [filter, setFilter] = useState<CommentsFilter>(defaultFilter)
  const [hideBots, setHideBots] = useState(false)
  const [filterMenuOpen, setFilterMenuOpen] = useState(false)
  const filterRef = useRef<HostInstance>(null)
  const [showResolved, setShowResolved] = useState(false)
  const [resolvedLimit, setResolvedLimit] = useState(COMMENT_PAGE)
  // A thread or comment pushes over the list like every drill-in; it keeps its id while it slides away.
  const threadPager = useOptionPager<'thread'>()
  const [openThreadId, setOpenThreadId] = useState<string | null>(null)
  const [focusReply, setFocusReply] = useState(false)
  const keyboardHeight = useKeyboardOcclusion()
  const [limit, setLimit] = useState(COMMENT_PAGE)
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
  const open = (filter === 'unresolved' ? unresolved : groups.filter((g) => !isResolvedGroup(g)))
    .filter(notBot)
    // Unresolved threads lead; conversation comments follow in timeline order.
    .sort((a, b) => Number(isUnresolvedThread(b)) - Number(isUnresolvedThread(a)))
  const resolved = filter === 'all' ? groups.filter(isResolvedGroup).filter(notBot) : []
  const openPage = visibleWithOverflow(open, limit)
  const resolvedPage = visibleWithOverflow(resolved, resolvedLimit)
  const { commentActions } = tab
  const isPr = details?.item.type === 'pr'
  const rowActions = usePrThreadActions(isPr ? commentActions : undefined, data?.pr.prRepo)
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
                reviewKind: 'PR',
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
  const row = (group: PRCommentGroup) => (
    <PrThreadRow
      key={getPRCommentGroupId(group)}
      group={group}
      actions={rowActions}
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
    setLimit(COMMENT_PAGE)
    setFilter(value)
  }
  const subtitle = data
    ? filter === 'unresolved'
      ? t('pullRequest.screens.commentsSubtitleUnresolved', '#{{number}} · {{count}} unresolved', {
          number: data.pr.number,
          count: unresolved.length
        })
      : t('pullRequest.screens.commentsSubtitleAll', '#{{number}} · {{count}} in all', {
          number: data.pr.number,
          count: groups.length
        })
    : undefined

  const list = (
    <ScreenFrame
      title={t('pullRequest.commentsSection.title', 'Comments')}
      subtitle={details ? subtitle : data ? `#${data.pr.number}` : undefined}
      onBack={onBack}
      trailing={
        // The menu anchors to a host view; IconButton takes no ref.
        <View ref={filterRef} collapsable={false}>
          <IconButton
            icon={ListFilter}
            // On (Paper's selected) whenever the list shows less or other than it opened with.
            selected={hideBots || filter !== defaultFilter}
            onPress={() => setFilterMenuOpen(true)}
            accessibilityLabel={t('pullRequest.screens.filterComments', 'Filter comments')}
          />
        </View>
      }
      footer={
        (canComment && data) || commentActions.error ? (
          // Outside the scroll view, so it lifts over the keyboard and a failed write shows even on an empty list.
          <View
            className="gap-2 bg-background px-4 pt-2"
            style={
              keyboardHeight > 0
                ? { marginBottom: keyboardHeight, paddingBottom: BAR_BOTTOM_KEYBOARD }
                : { paddingBottom: Math.max(bottomInset, BAR_BOTTOM) }
            }
          >
            {commentActions.error ? (
              <Text variant="footnote" tone="danger">
                {commentActions.error}
              </Text>
            ) : null}
            {canComment && data ? (
              <PRCommentComposer
                placeholder={t('pullRequest.screens.commentOnPr', 'Comment on #{{number}}…', {
                  number: data.pr.number
                })}
                submitLabel={t('pullRequest.commentsSection.comment', 'Comment')}
                submitting={commentActions.isRootBusy}
                draftKey={commentActions.draftKey(null)}
                onSubmit={commentActions.addRootComment}
                inline
              />
            ) : null}
          </View>
        ) : null
      }
    >
      {!data ? (
        <NotReady tab={tab} />
      ) : data.details === null ? (
        <View className="flex-1 items-center justify-center">
          <Spinner label={t('components.prSidebar.loading', 'Loading pull request…')} />
        </View>
      ) : !details ? (
        <MobileLoadErrorState
          error={t(
            'pullRequest.commentsSection.commentsLoadFailedRetry',
            'Could not load comments.'
          )}
          onRetry={() => tab.refetch({ includeDetails: true })}
        />
      ) : openPage.visible.length === 0 && resolved.length === 0 ? (
        <EmptyState
          icon={MessageCircle}
          title={
            filter === 'unresolved'
              ? t('pullRequest.screens.noUnresolved', 'No unresolved threads.')
              : t('pullRequest.commentsSection.noComments', 'No comments yet.')
          }
          action={
            filter === 'unresolved' && groups.length > 0
              ? {
                  label: t('pullRequest.screens.showAll', 'Show all'),
                  onPress: () => pickFilter('all')
                }
              : undefined
          }
        />
      ) : (
        <ScrollView
          contentContainerStyle={{ paddingBottom: LIST_END_SPACE }}
          keyboardShouldPersistTaps="handled"
          automaticallyAdjustKeyboardInsets
        >
          {openPage.visible.map(row)}
          {openPage.hiddenCount > 0 ? (
            <ShowMore
              count={Math.min(openPage.hiddenCount, COMMENT_PAGE)}
              onPress={() => setLimit((value) => value + COMMENT_PAGE)}
            />
          ) : null}
          {resolved.length > 0 ? (
            <View>
              <SectionHeader
                title={t('pullRequest.screens.resolved', 'Resolved')}
                count={resolved.length}
                expanded={showResolved}
                onToggle={() => setShowResolved((value) => !value)}
              />
              {showResolved ? resolvedPage.visible.map(row) : null}
              {showResolved && resolvedPage.hiddenCount > 0 ? (
                <ShowMore
                  count={Math.min(resolvedPage.hiddenCount, COMMENT_PAGE)}
                  onPress={() => setResolvedLimit((value) => value + COMMENT_PAGE)}
                />
              ) : null}
            </View>
          ) : null}
          {hasBotFindings ? (
            <View className="px-4 pt-3">
              <AgentLaunchNotice
                availability={tab.triage.availability}
                success={askNotice.success}
                error={askNotice.error}
                warning={askNotice.warning}
                hostUpdate={askNotice.hostUpdate}
                undeliveredPrompt={askNotice.undeliveredPrompt}
                opens={askNotice.opens}
                // AgentLaunchNotice takes a text style: footnote in danger-text, or muted for a
                // host that can't start agents (a quiet fact, not an error).
                errorStyle={{
                  ...textStyles.footnote,
                  color: canAsk ? colors.dangerText : colors.mutedForeground
                }}
              />
            </View>
          ) : null}
        </ScrollView>
      )}
    </ScreenFrame>
  )

  return (
    <View className="flex-1">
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
      <Menu
        visible={filterMenuOpen}
        anchorRef={filterRef}
        onClose={() => setFilterMenuOpen(false)}
        groups={[
          [
            {
              // Paper's Menu has no count slot, so the count rides in the label.
              label: t('pullRequest.screens.filterWithCount', '{{label}} ({{count}})', {
                label: t('pullRequest.screens.unresolved', 'Unresolved'),
                count: unresolved.length
              }),
              checked: filter === 'unresolved',
              onPress: () => pickFilter('unresolved')
            },
            {
              label: t('pullRequest.screens.filterWithCount', '{{label}} ({{count}})', {
                label: t('pullRequest.screens.all', 'All'),
                count: groups.length
              }),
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

function ShowMore({ count, onPress }: { count: number; onPress: () => void }) {
  const t = useMobileTranslation()
  return (
    <View className="h-11 items-center justify-center">
      <Button
        label={t('pullRequest.commentsSection.showMore', 'Show {{count}} more', { count })}
        variant="tertiary"
        size="sm"
        onPress={onPress}
      />
    </View>
  )
}

function isUnresolvedThread(group: PRCommentGroup): boolean {
  return group.kind === 'thread' && group.root.isResolved !== true
}

function isResolvedGroup(group: PRCommentGroup): boolean {
  return getPRCommentGroupRoot(group).isResolved === true
}
