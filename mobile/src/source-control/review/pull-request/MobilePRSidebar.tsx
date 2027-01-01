import {
  useCallback,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react'
import {
  Pressable,
  ScrollView,
  Text,
  View,
  type HostInstance,
  type ScrollViewInstance
} from 'react-native'
import { FileDiff, MoreHorizontal, RotateCw } from 'lucide-react-native'
import { MobileLoadErrorState, MobileStateView } from '../../../components/feedback/MobileStateView'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { pressedStyle } from '../../../theme/mobile-theme'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import type { PrSidebarData } from './mobile-pr-sidebar-state'
import { isPrSidebarDetailsPlaceholder } from './mobile-pr-sidebar-state'
import { prSidebarRenderBranch } from './mobile-pr-sidebar-presentation'
import { ListGroup, ListRow, LIST_LEADING_INSET } from '../../../components/list/ListGroup'
import { ArrivalFade } from '../../../components/motion/ArrivalFade'
import { MiddleEllipsisText } from '../../../components/text/MiddleEllipsisText'
import { useNow } from '../../../hooks/use-now'
import { commentRelativeTime } from './comments/pr-comment-relative-time'
import { prStateBadge } from './checks/pr-checks-presentation'
import { statusColor } from '../status/pr-sidebar-status-color'
import { PrStateIcon } from '../status/PrStateIcon'
import { PrTabEmptyState } from './overview/PrTabEmptyState'
import {
  PrChangesValue,
  PrDescription,
  PrGateIcon,
  prChangesSummary
} from './overview/PrTabOverviewCards'
import { PrTabBottomAction } from './actions/PrTabBottomAction'
import { MobilePrTabSheets } from './MobilePrTabSheets'
import { PrTabScreenView } from './PrTabScreenView'
import { buildPrGateRows, type PrGateRow } from './overview/pr-tab-gates'
import {
  useMobilePrTab,
  type MobilePrCreateSettled,
  type MobilePrTab,
  type PrTabScreen
} from './use-mobile-pr-tab'
import { usePrTabMenuGroups } from './actions/use-pr-tab-menu'
import { openExternalLink as openMobilePrUrl } from '../../../platform/external-links/external-link'
import { OutsideNavRail } from '../../../layout/nav-rail-scope'
import { NavBarButton, NavBarButtonGroup } from '../../../components/nav-bar/NavBarButton'
import { PullDownMenu } from '../../../components/nav-bar/PullDownMenu'
import { useBackClaim } from '../../../navigation/use-back-claim'
import { prTabStylesSheet } from './pr-tab-styles'
import { mobilePrSidebarStylesSheet } from './mobile-pr-sidebar-styles'
import { useThemedStyles } from '../../../theme/themed-styles'
import { formatReviewNumber } from './mobile-gitlab-mr-adapter'
import { LoadedContent } from '../../../components/motion/LoadedContent'

type BranchCompare = { commitsAhead?: number; baseRef: string } | null

type BodyProps = {
  tab: MobilePrTab
  onRetry: () => void
  bottomInset?: number
  /** Opens the PR's files; absent beside a diff, which lists them itself. */
  onOpenFiles?: () => void
  branchCompare?: BranchCompare
  /** The dock's bottom action. The hub passes none: its next-step bar is the one bottom action there. */
  footer?: ReactNode
  /** The hub's grey grouped page; the dock beside a diff keeps the screen's own ground. */
  grouped?: boolean
}

// The PR tab answers "can I merge, and what's blocking it": identity, gates, changes, description.
export function MobilePrTabBody({
  tab,
  onRetry,
  bottomInset = 0,
  onOpenFiles,
  branchCompare = null,
  footer = null,
  grouped = false
}: BodyProps) {
  const styles = useThemedStyles(prTabStylesSheet)
  const sidebarStyles = useThemedStyles(mobilePrSidebarStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const { state, actions } = tab
  const branch = prSidebarRenderBranch(state)
  const scrollRef = useRef<ScrollViewInstance>(null)
  const restoreScroll = useEffectEvent(() =>
    scrollRef.current?.scrollTo({ y: tab.keptPlace().scrollY, animated: false })
  )
  useLayoutEffect(() => {
    if (branch === 'ready') {
      restoreScroll()
    }
  }, [branch])

  const blockedFallback =
    tab.provider === 'gitlab'
      ? t(
          'components.prSidebar.notPermittedGitLab',
          'Not permitted — your GitLab account is not connected.'
        )
      : t(
          'components.prSidebar.notPermitted',
          'Not permitted — your GitHub account is not connected.'
        )
  if (branch === 'loading') {
    const title =
      tab.provider === 'gitlab'
        ? t('components.prSidebar.loadingMr', 'Loading merge request…')
        : t('components.prSidebar.loading', 'Loading pull request…')
    return <MobileStateView loading title={title} />
  }
  if (branch === 'error') {
    return (
      <MobileLoadErrorState
        error={state.kind === 'error' ? state.message : null}
        onRetry={onRetry}
      />
    )
  }
  if (branch === 'hidden') {
    return null
  }
  if (branch === 'blocked' || actions.blocked) {
    // Permanent block: render directly so the user sees why without a misleading Retry button.
    const message = actions.blocked ?? (state.kind === 'blocked' ? state.message : blockedFallback)
    return (
      <View style={styles.stateArea}>
        <Text style={styles.blockedText}>{message}</Text>
      </View>
    )
  }
  // A failed refresh keeps the accepted result; its line sits above the content so nothing below remounts.
  const refreshFailed =
    (state.kind === 'ready' || state.kind === 'none') && state.refreshFailed === true ? (
      <View style={sidebarStyles.refreshFailedRow}>
        <Text style={sidebarStyles.refreshFailedText}>
          {tab.provider === 'gitlab'
            ? t('session.prActionsEngine.refreshFailedMr', 'Failed to refresh merge request.')
            : t('session.prActionsEngine.refreshFailed', 'Failed to refresh pull request.')}
        </Text>
        <Pressable
          style={({ pressed }) => [sidebarStyles.retryButton, pressed && pressedStyle]}
          onPress={onRetry}
          accessibilityRole="button"
          accessibilityLabel={
            tab.provider === 'gitlab'
              ? t('components.prSidebar.retryLoadingMr', 'Retry loading merge request')
              : t('components.prSidebar.retryLoading', 'Retry loading pull request')
          }
        >
          <RotateCw size={14} color={colors.textPrimary} strokeWidth={2.2} />
          <Text style={sidebarStyles.retryText}>{t('common.retry', 'Retry')}</Text>
        </Pressable>
      </View>
    ) : null
  const container = [styles.container, grouped && styles.containerGrouped]
  if (branch === 'none') {
    return (
      <LoadedContent style={container}>
        <ScrollView
          style={styles.scroll}
          // The empty state centres in the room left above the Link row.
          contentContainerStyle={[
            styles.content,
            styles.contentFill,
            !footer && { paddingBottom: bottomInset }
          ]}
        >
          {refreshFailed}
          <PrTabEmptyState tab={tab} branchCompare={branchCompare} />
        </ScrollView>
        {footer}
      </LoadedContent>
    )
  }
  if (branch !== 'ready' || state.kind !== 'ready') {
    return null
  }
  return (
    <LoadedContent style={container}>
      <ScrollView
        ref={scrollRef}
        style={styles.scroll}
        contentContainerStyle={[styles.content, !footer && { paddingBottom: bottomInset }]}
        showsVerticalScrollIndicator={false}
        onScroll={({ nativeEvent }) => {
          // The page reports a last scroll after a tab switch removed the list, which then measures 0.
          if (nativeEvent.layoutMeasurement.height > 0) {
            tab.keepPlace({ scrollY: nativeEvent.contentOffset.y })
          }
        }}
        scrollEventThrottle={16}
      >
        {refreshFailed}
        <PrTabSections tab={tab} data={state.data} onOpenFiles={onOpenFiles} />
      </ScrollView>
      {footer}
    </LoadedContent>
  )
}

function PrTabSections({
  tab,
  data,
  onOpenFiles
}: {
  tab: MobilePrTab
  data: PrSidebarData
  onOpenFiles?: () => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const pr = data.pr
  const changes = prChangesSummary(data, t)
  const [arrives] = useState(data.details === null)
  // Rows drawn before the details keep the height of two lines, so what arrives moves nothing.
  const [roomyRows] = useState(() => arrives || tab.keptPlace().roomyRows)
  const { keepPlace } = tab
  useLayoutEffect(() => keepPlace({ roomyRows }), [keepPlace, roomyRows])
  const gates = useMemo(
    () =>
      buildPrGateRows(
        {
          provider: data.provider ?? 'github',
          pr,
          details: data.details,
          checks: data.checks,
          checksError: data.checksError,
          gitlabApprovalState: data.gitlabApprovalState,
          gitlabReviewers: data.gitlabReviewers,
          botAuthorOverrides: tab.botAuthorOverrides
        },
        t
      ),
    [data, pr, tab.botAuthorOverrides, t]
  )
  const openGate = (row: PrGateRow): (() => void) | undefined => {
    switch (row.target) {
      case 'checks':
        return tab.openChecksScreen
      case 'comments':
        return tab.openCommentsScreen
      case 'reviewers':
        return tab.openReviewersSheet
      case null:
        return undefined
    }
  }
  return (
    <>
      <PrTabHeader data={data} />
      <ListGroup separatorInset={LIST_LEADING_INSET}>
        {gates.map((row) => {
          const onPress = openGate(row)
          return (
            <ListRow
              key={row.key}
              title={row.title}
              subtitle={
                row.subtitle ??
                (roomyRows && (row.key === 'threads' || row.key === 'approvals') ? '' : undefined)
              }
              leading={<PrGateIcon row={row} />}
              navigates={row.target === 'checks' || row.target === 'comments'}
              picker={row.target === 'reviewers'}
              onPress={onPress}
            />
          )
        })}
        {changes ? (
          <ArrivalFade key="changes" animate={arrives}>
            <ListRow
              title={changes.title}
              subtitle={changes.meta}
              leading={<FileDiff size={20} color={colors.textSecondary} strokeWidth={2} />}
              accessory={<PrChangesValue summary={changes} />}
              navigates={onOpenFiles !== undefined}
              onPress={onOpenFiles}
              accessibilityLabel={`${changes.title}, +${changes.additions} −${changes.deletions}, ${changes.meta}`}
            />
          </ArrivalFade>
        ) : data.details === null ? (
          <ListRow key="changes-loading" title="" subtitle="" />
        ) : null}
      </ListGroup>
      <PrDescription tab={tab} data={data} />
    </>
  )
}

function PrTabHeader({ data }: { data: PrSidebarData }) {
  const styles = useThemedStyles(prTabStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const now = useNow(60_000)
  const { pr, details } = data
  const [arrives] = useState(details === null)
  const item = details && !isPrSidebarDetailsPlaceholder(details) ? details.item : null
  const badge = prStateBadge(pr.state, t)
  const badgeColor = statusColor(badge.token, colors)
  const author = item?.author ?? null
  const updatedAt = item?.updatedAt || pr.updatedAt
  const meta = [
    author,
    updatedAt
      ? t('pullRequest.tab.updated', 'updated {{time}}', {
          time: commentRelativeTime(updatedAt, now, t)
        })
      : null
  ]
    .filter(Boolean)
    .join(' · ')
  const headRef = item?.branchName ?? pr.headRefName ?? null
  const baseRef = item?.baseRefName ?? pr.baseRefName ?? null
  return (
    <View style={styles.header}>
      <View style={styles.metaRow}>
        <View style={[styles.badge, { borderColor: badgeColor }]}>
          <PrStateIcon state={pr.state} size={12} color={badgeColor} strokeWidth={2.2} />
          <Text style={[styles.badgeText, { color: badgeColor }]}>{badge.label}</Text>
        </View>
        <Text style={styles.number}>
          {formatReviewNumber(data.provider ?? 'github', pr.number)}
        </Text>
        {meta ? (
          <Text style={styles.meta} numberOfLines={1}>
            {meta}
          </Text>
        ) : null}
      </View>
      <Text style={styles.title} accessibilityRole="header">
        {item?.title ?? pr.title}
      </Text>
      {headRef && baseRef ? (
        // A long branch loses its middle, so where it goes stays in view (the page measures to cut it).
        <ArrivalFade animate={arrives}>
          <MiddleEllipsisText style={styles.refs} text={`${headRef} → ${baseRef}`} />
        </ArrivalFade>
      ) : details === null ? (
        <View style={styles.refsLoading} />
      ) : null}
    </View>
  )
}

type SidebarProps = Omit<Parameters<typeof useMobilePrTab>[0], 'onOpenScreen'> & {
  onRetry: () => void
  bottomInset?: number
}

/** The PR tab outside the Source Control hub (the diff review dock), with its own screens, menu and sheets. */
export function MobilePRSidebar({ onRetry, bottomInset = 0, ...input }: SidebarProps) {
  const styles = useThemedStyles(prTabStylesSheet)
  const t = useMobileTranslation()
  const [screen, setScreen] = useState<PrTabScreen | null>(null)
  const { refetch } = input
  // The dock has no Created notice, so "already open" or "created but not refreshed" opens the PR instead.
  const onCreateSettled = useCallback(({ created }: MobilePrCreateSettled) => {
    if (created?.warning) {
      openMobilePrUrl(created.url)
    }
  }, [])
  const tab = useMobilePrTab({
    ...input,
    onOpenScreen: setScreen,
    onCreateSettled,
    live: screen === 'comments' ? 'details' : 'checks'
  })
  // The user's explicit Refresh asks the server for the canonical details.
  const refresh = () => refetch({ includeDetails: true, refresh: true })
  const prMenuGroups = usePrTabMenuGroups(tab, refresh)
  // Without a PR the dock still needs Refresh, e.g. after a PR is opened on the web.
  const menuGroups = prMenuGroups ?? [
    [
      {
        id: 'refresh',
        label: t('pullRequest.menu.refresh', 'Refresh'),
        closeBeforePress: true,
        onPress: refresh
      }
    ]
  ]
  const moreRef = useRef<HostInstance>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const close = () => setScreen(null)
  // The dock's drawer would otherwise take Back and close the whole PR panel from a pushed screen.
  useBackClaim(
    screen
      ? () => {
          setScreen(null)
          return true
        }
      : null
  )
  return (
    <View style={styles.container}>
      {screen ? (
        <OutsideNavRail>
          <PrTabScreenView screen={screen} tab={tab} onBack={close} bottomInset={bottomInset} />
        </OutsideNavRail>
      ) : (
        <>
          <View style={styles.dockBar}>
            <NavBarButtonGroup>
              <NavBarButton
                ref={moreRef}
                icon={MoreHorizontal}
                onPress={() => setMenuOpen(true)}
                active={menuOpen}
                accessibilityLabel={
                  tab.provider === 'gitlab'
                    ? t('pullRequest.tab.moreActionsMr', 'More merge request actions')
                    : t('pullRequest.tab.moreActions', 'More pull request actions')
                }
              />
            </NavBarButtonGroup>
            <PullDownMenu
              visible={menuOpen}
              anchorRef={moreRef}
              groups={menuGroups}
              onClose={() => setMenuOpen(false)}
            />
          </View>
          <MobilePrTabBody
            tab={tab}
            onRetry={onRetry}
            bottomInset={bottomInset}
            footer={<PrTabBottomAction tab={tab} bottomInset={bottomInset} />}
          />
        </>
      )}
      <MobilePrTabSheets tab={tab} />
    </View>
  )
}
