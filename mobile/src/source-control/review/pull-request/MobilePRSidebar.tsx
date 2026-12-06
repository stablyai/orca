import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react'
import type { HostInstance } from 'react-native'
import {
  CircleCheck,
  CircleDashed,
  CircleMinus,
  CircleX,
  FileDiff,
  LoaderCircle,
  MessageCircle,
  MoreHorizontal,
  RotateCw,
  type LucideIcon
} from 'lucide-react-native'
import { MobileLoadErrorState } from '../../../components/feedback/MobileStateView'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { PrSidebarData } from './mobile-pr-sidebar-state'
import { isPrSidebarDetailsPlaceholder } from './mobile-pr-sidebar-state'
import { prSidebarRenderBranch } from './mobile-pr-sidebar-presentation'
import { MiddleEllipsisText } from '../../../components/text/MiddleEllipsisText'
import { useNow } from '../../../hooks/use-now'
import { commentRelativeTime } from './comments/pr-comment-relative-time'
import { prStateBadge } from './checks/pr-checks-presentation'
import { prStateTone } from '../status/pr-status-tone'
import { PrTabEmptyState } from './overview/PrTabEmptyState'
import { PrChangesValue, PrDescription, prChangesSummary } from './overview/PrTabOverviewCards'
import { PrTabBottomAction } from './actions/PrTabBottomAction'
import { MobilePrTabSheets } from './MobilePrTabSheets'
import { PrTabScreenView } from './PrTabScreenView'
import { buildPrGateRows, type PrGateRow, type PrGateTone } from './overview/pr-tab-gates'
import {
  useMobilePrTab,
  type MobilePrCreateSettled,
  type MobilePrTab,
  type PrTabScreen
} from './use-mobile-pr-tab'
import { usePrTabMenuGroups } from './actions/use-pr-tab-menu'
import { openExternalLink as openMobilePrUrl } from '../../../platform/external-links/external-link'
import { useBackClaim } from '../../../navigation/use-back-claim'
import { cn, ScrollView, styled, View } from '../../../ui/primitives'
import { Text } from '../../../ui/components/Text'
import { StatusBadge } from '../../../ui/components/Badge'
import { Button } from '../../../ui/components/Button'
import { IconButton } from '../../../ui/components/IconButton'
import { ListRow } from '../../../ui/components/ListRow'
import { ListSection } from '../../../ui/components/ListSection'
import { Menu } from '../../../ui/components/Menu'
import { Spinner } from '../../../ui/components/Progress'
import { Icon } from '../../../ui/icon'
import { useUiColors } from '../../../ui/theme/use-ui-colors'

// The refs line keeps MiddleEllipsisText's middle cut, styled through className.
const RefsText = styled(MiddleEllipsisText)

type BranchCompare = { commitsAhead?: number; baseRef: string } | null

// Room under the description.
const PAGE_END_SPACE = 16

type BodyProps = {
  tab: MobilePrTab
  onRetry: () => void
  bottomInset?: number
  /** Opens the Changes segment from the changes card; absent outside the hub. */
  onOpenChanges?: () => void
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
  onOpenChanges,
  branchCompare = null,
  footer = null,
  grouped = false
}: BodyProps) {
  const t = useMobileTranslation()
  const { state, actions } = tab
  const branch = prSidebarRenderBranch(state)

  if (branch === 'loading') {
    return (
      <View className="flex-1 items-center justify-center">
        <Spinner label={t('components.prSidebar.loading', 'Loading pull request…')} />
      </View>
    )
  }
  if (branch === 'error') {
    return (
      <MobileLoadErrorState
        error={state.kind === 'error' ? state.message : null}
        onRetry={onRetry}
      />
    )
  }
  if (branch === 'blocked' || actions.blocked) {
    // Permanent R9 block has no retry styling; mutation-time blocked actions reach this state too.
    const message =
      actions.blocked ??
      (state.kind === 'blocked'
        ? state.message
        : t(
            'components.prSidebar.notPermitted',
            'Not permitted — your GitHub account is not connected.'
          ))
    return (
      <View className="flex-1 justify-center p-4">
        <Text variant="body" tone="muted" className="text-center">
          {message}
        </Text>
      </View>
    )
  }
  // A failed refresh keeps the accepted result; its line sits above the content so nothing below remounts.
  const refreshFailed =
    (state.kind === 'ready' || state.kind === 'none') && state.refreshFailed === true ? (
      <View className="flex-row items-center gap-3 px-4 pt-3">
        <Text variant="subhead" tone="muted" className="flex-1">
          {t('session.prActionsEngine.refreshFailed', 'Failed to refresh pull request.')}
        </Text>
        <Button
          label={t('common.retry', 'Retry')}
          icon={RotateCw}
          variant="secondary"
          size="sm"
          onPress={onRetry}
          accessibilityLabel={t('components.prSidebar.retryLoading', 'Retry loading pull request')}
        />
      </View>
    ) : null
  const container = cn('flex-1', grouped ? 'bg-background-grouped' : 'bg-background')
  if (branch === 'none') {
    return (
      <View className={container}>
        <ScrollView
          // The empty state centres in the room left above the Link row.
          contentContainerClassName="grow"
          contentContainerStyle={{ paddingBottom: footer ? 0 : bottomInset }}
        >
          {refreshFailed}
          <PrTabEmptyState tab={tab} branchCompare={branchCompare} grouped={grouped} />
        </ScrollView>
        {footer}
      </View>
    )
  }
  if (branch !== 'ready' || state.kind !== 'ready') {
    return null
  }
  return (
    <View className={container}>
      <ScrollView
        contentContainerStyle={{ paddingBottom: (footer ? 0 : bottomInset) + PAGE_END_SPACE }}
        showsVerticalScrollIndicator={false}
      >
        {refreshFailed}
        <PrTabSections
          tab={tab}
          data={state.data}
          onOpenChanges={onOpenChanges}
          grouped={grouped}
        />
      </ScrollView>
      {footer}
    </View>
  )
}

function PrTabSections({
  tab,
  data,
  onOpenChanges,
  grouped
}: {
  tab: MobilePrTab
  data: PrSidebarData
  onOpenChanges?: () => void
  grouped: boolean
}) {
  const t = useMobileTranslation()
  const pr = data.pr
  const changes = prChangesSummary(data, t)
  const gates = useMemo(
    () =>
      buildPrGateRows(
        {
          pr,
          details: data.details,
          checks: data.checks,
          checksError: data.checksError,
          botAuthorOverrides: tab.botAuthorOverrides
        },
        t
      ),
    [data.checks, data.checksError, data.details, pr, tab.botAuthorOverrides, t]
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
      <ListSection variant={grouped ? 'grouped' : 'plain'} first>
        {gates.map((row) => {
          const onPress = openGate(row)
          return (
            <ListRow
              key={row.key}
              title={row.title}
              subtitle={row.subtitle ?? undefined}
              leading={{ kind: 'custom', node: <GateIcon row={row} />, width: 24 }}
              // A gate that opens a screen, or the reviewers picker.
              navigates={row.target !== null}
              onPress={onPress}
            />
          )
        })}
        {changes ? (
          <ListRow
            key="changes"
            title={changes.title}
            subtitle={changes.meta}
            leading={{ kind: 'custom', node: <GateGlyph icon={FileDiff} />, width: 24 }}
            trailing={<PrChangesValue summary={changes} />}
            navigates={onOpenChanges !== undefined}
            onPress={onOpenChanges}
            accessibilityLabel={`${changes.title}, +${changes.additions} −${changes.deletions}, ${changes.meta}`}
          />
        ) : null}
      </ListSection>
      <PrDescription tab={tab} data={data} grouped={grouped} />
    </>
  )
}

function PrTabHeader({ data }: { data: PrSidebarData }) {
  const t = useMobileTranslation()
  const now = useNow(60_000)
  const { pr, details } = data
  const item = details && !isPrSidebarDetailsPlaceholder(details) ? details.item : null
  const badge = prStateBadge(pr.state, t)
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
  // Paper's Detail header: title 20/25 over a muted subhead, 16 above and 8 below.
  return (
    <View className="gap-0.5 px-4 pt-4 pb-2">
      <View className="flex-row flex-wrap items-center gap-2 pb-1">
        <StatusBadge label={badge.label} tone={prStateTone(pr.state)} />
        <Text variant="footnote" weight="semibold">
          #{pr.number}
        </Text>
        {meta ? (
          <Text variant="footnote" tone="muted" numberOfLines={1} className="shrink">
            {meta}
          </Text>
        ) : null}
      </View>
      <Text variant="title" accessibilityRole="header">
        {item?.title ?? pr.title}
      </Text>
      {headRef && baseRef ? (
        // A long branch loses its middle, so where it goes stays in view (the page measures to cut it).
        <RefsText
          className="font-mono text-footnote text-muted-foreground"
          text={`${headRef} → ${baseRef}`}
        />
      ) : null}
    </View>
  )
}

const GATE_ICON: Record<Exclude<PrGateTone, 'loading'>, LucideIcon> = {
  passed: CircleCheck,
  blocking: CircleX,
  waiting: CircleDashed,
  idle: CircleMinus
}

// A 20 gate icon centred in the row's 24 leading slot.
function GateGlyph({ icon, color }: { icon: LucideIcon; color?: string }) {
  const colors = useUiColors()
  return (
    <View className="w-6 items-center">
      <Icon icon={icon} size={20} color={color ?? colors.mutedForeground} />
    </View>
  )
}

function GateIcon({ row }: { row: PrGateRow }) {
  const colors = useUiColors()
  if (row.tone === 'loading') {
    return (
      <View className="w-6 items-center">
        <Spinner />
      </View>
    )
  }
  const glyph =
    row.tone === 'waiting' && row.key === 'threads'
      ? MessageCircle
      : row.tone === 'waiting' && row.key === 'checks'
        ? LoaderCircle
        : GATE_ICON[row.tone]
  // Paper's icon + grey text: the icon carries the status colour, the row's words stay grey.
  const color =
    row.tone === 'passed'
      ? colors.successText
      : row.tone === 'blocking'
        ? colors.dangerText
        : row.tone === 'waiting'
          ? colors.warningText
          : colors.mutedForeground
  return <GateGlyph icon={glyph} color={color} />
}

type SidebarProps = Omit<Parameters<typeof useMobilePrTab>[0], 'onOpenScreen'> & {
  onRetry: () => void
  bottomInset?: number
}

/** The PR tab outside the Source Control hub (the diff review dock), with its own screens, menu and sheets. */
export function MobilePRSidebar({ onRetry, bottomInset = 0, ...input }: SidebarProps) {
  const t = useMobileTranslation()
  const [screen, setScreen] = useState<PrTabScreen | null>(null)
  const { refetch } = input
  const onCreateSettled = useCallback(
    ({ created }: MobilePrCreateSettled) => {
      if (!created) {
        return
      }
      refetch({ includeDetails: true })
      // The dock has no Created notice, so "already open" or "created but not refreshed" opens the PR instead.
      if (created.warning) {
        openMobilePrUrl(created.url)
      }
    },
    [refetch]
  )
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
    <View className="flex-1 bg-background">
      {screen ? (
        <PrTabScreenView screen={screen} tab={tab} onBack={close} bottomInset={bottomInset} />
      ) : (
        <>
          <View className="flex-row justify-end px-1">
            {/* The menu anchors to a host view; IconButton takes no ref. */}
            <View ref={moreRef} collapsable={false}>
              <IconButton
                icon={MoreHorizontal}
                onPress={() => setMenuOpen(true)}
                accessibilityLabel={t('pullRequest.tab.moreActions', 'More pull request actions')}
              />
            </View>
            <Menu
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
