import { useRef, useState } from 'react'
import { Pressable, Text, type HostInstance } from 'react-native'
import {
  CalendarClock,
  ChevronLeft,
  Gauge,
  Link,
  List,
  MoreHorizontal,
  Network,
  PanelLeftClose,
  Server,
  SquareTerminal,
  UserCircle
} from 'lucide-react-native'
import type { ActionSheetAction } from '../components/sheets/ActionSheetModal'
import { hostUsagePath } from '../fleet/host-usage-route'
import { hostDiagnosticsAction, hostEditAction } from '../host-list-action-sheet-actions'
import { NavBar, NavBarSubtitleText } from '../components/nav-bar/NavBar'
import { NavBarButton } from '../components/nav-bar/NavBarButton'
import { PullDownMenu } from '../components/nav-bar/PullDownMenu'
import { StatusDot } from '../components/feedback/StatusDot'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import { useRefreshHint } from '../query/refresh-hint'
import { pressedStyle, spacing, type } from '../theme/mobile-theme'
import { triggerSelection } from '../platform/haptics/haptics'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useCalmConnectionState } from '../transport/connection/calm-connection-state'
import {
  isConnectionOutage,
  verdictDisplayLabel,
  verdictLabelBesideName,
  type ConnectionVerdict
} from '../transport/connection/connection-health'
import { useHostOfflineBanner } from '../components/host-connection/HostOfflineBanner'
import { formatOfflineAsOfTime } from '../components/host-connection/offline-as-of-time'
import type { HostScreenController } from './use-host-screen-controller'
import { HostSharedLinksSheet } from './host-shared-links-sheet'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import { MCP_SERVERS_RUNTIME_CAPABILITY } from '../../../src/shared/mcp-servers/mcp-servers'
import { FLEET_DASHBOARD_RUNTIME_CAPABILITY } from '#shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import { useRouteCapability } from '../worktree/execution-hosts/use-route-capability'
import { useHostFleetTitlePress } from './use-host-fleet-title-press'
import { useComputerMenuReadAhead } from './use-computer-menu-read-ahead'

function isErrorVerdict(v: ConnectionVerdict): boolean {
  return isConnectionOutage(v) || v.kind === 'auth-failed'
}

/** The computer's one status line: under the page title, and under the bar title once scrolled.
 *  Offline, it says since when, and the page title's copy offers the one Reconnect. */
function HostConnectionStatus({
  controller,
  withReconnect = false
}: {
  controller: HostScreenController
  /** The page title's line, which has room for Reconnect; the bar's stays one quiet line. */
  withReconnect?: boolean
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const uiLocale = useMobileUiLocale()
  const { client, catalog, connectionVerdict, connState, hostDisplay, hostId, lastConnectedAt } =
    controller
  // Why: a drop healed in a few seconds must not flash the host dot amber.
  const presentedConnState = useCalmConnectionState(connState, lastConnectedAt, hostId)
  const calmed = presentedConnState !== connState && !isErrorVerdict(connectionVerdict)
  const outage = isConnectionOutage(connectionVerdict)
  // When the shown rows were last live: the drop this document saw, else when they were read.
  const offlineAsOf =
    useHostOfflineBanner({
      client,
      connState,
      lastConnectedAt,
      outage,
      hasData: true,
      asOf: catalog.readAt,
      live: true
    })?.asOf ?? null
  // A relay's own reason (sign in, computer off) says more than a time.
  const offlineSince =
    outage && !connectionVerdict.detail && offlineAsOf !== null
      ? t('hostScreen.hostScreenHeader.offlineSince', 'Offline since {{time}}', {
          time: formatOfflineAsOfTime(offlineAsOf, t, uiLocale)
        })
      : null
  const statusText =
    offlineSince !== null
      ? outage && connectionVerdict.hint
        ? verdictDisplayLabel({ ...connectionVerdict, label: offlineSince }, t)
        : offlineSince
      : connectionVerdict.kind === 'auth-failed'
        ? t('hostScreen.hostScreenHeader.notConnected', 'Not connected')
        : isErrorVerdict(connectionVerdict)
          ? verdictLabelBesideName(connectionVerdict, t)
          : presentedConnState === 'connected'
            ? (hostDisplay.machineLine ??
              hostDisplay.descriptorLine ??
              t('connection.connectionHealth.connected', 'Connected'))
            : connectionVerdict.label
  // A list with nothing to show offers Reconnect in its own body instead.
  const shownRows = controller.feed
    ? controller.sectionsResult.sections.length
    : controller.displayWorktrees.length
  const reconnects = withReconnect && outage && shownRows > 0
  return (
    <>
      {calmed ? (
        <StatusDot state={presentedConnState} />
      ) : (
        <StatusDot state={connState} verdict={connectionVerdict} />
      )}
      <NavBarSubtitleText>{statusText}</NavBarSubtitleText>
      {reconnects ? (
        <Pressable
          style={({ pressed }) => [styles.reconnect, pressed && pressedStyle]}
          onPress={() => {
            triggerSelection()
            controller.redial()
          }}
          disabled={controller.redialing}
          accessibilityRole="button"
        >
          <Text style={[styles.reconnectText, controller.redialing && styles.redialing]}>
            {controller.redialing
              ? t('connection.connectionHealth.connecting', 'Connecting…')
              : t('hostScreen.hostScreenHeader.reconnect', 'Reconnect')}
          </Text>
        </Pressable>
      ) : null}
    </>
  )
}

// Reconnect is a 44 pt target around the subtitle's 16 pt line; the overhang keeps the title block's height.
const RECONNECT_TARGET = 44
const RECONNECT_OVERHANG = -(RECONNECT_TARGET - type.navSubtitle.lineHeight) / 2

export function HostScreenHeader({ controller }: { controller: HostScreenController }) {
  const t = useMobileTranslation()
  const {
    actions,
    client,
    connState,
    embedded,
    floatingWorkspaceEnabled,
    hidden,
    hostId,
    hostDisplay,
    onHideSidebar,
    router
  } = controller
  const moreRef = useRef<HostInstance>(null)
  const openFleet = useHostFleetTitlePress(controller)
  const [menuOpen, setMenuOpen] = useState(false)
  const [sharedLinksOpen, setSharedLinksOpen] = useState(false)
  if (hidden && (menuOpen || sharedLinksOpen)) {
    setMenuOpen(false)
    setSharedLinksOpen(false)
  }
  useComputerMenuReadAhead(hostId, client, menuOpen)
  // The computer's own bot links, once it lists bots; a server's live under that server's account.
  const listsBots = controller.bots.some(
    (entry) => entry.kind === 'listed' && entry.hostId === LOCAL_EXECUTION_HOST_ID
  )
  const showRefreshLine = useRefreshHint(controller.catalog.revalidating)
  const disconnected = connState !== 'connected'
  // Only on a host that serves MCP servers; a host that hasn't answered yet lists nothing.
  const mcpServers = useRouteCapability(MCP_SERVERS_RUNTIME_CAPABILITY)
  // Only while the coordinator's owner has its Fleet page on.
  const fleet = useRouteCapability(FLEET_DASHBOARD_RUNTIME_CAPABILITY)
  const hostPath = `/h/${encodeURIComponent(hostId)}`

  // The first four open offline too: each shows what it kept, or its own way back.
  const navigationGroup: ActionSheetAction[] = [
    {
      id: 'tasks',
      label: t('hostScreen.hostScreenHeader.tasks', 'Tasks'),
      icon: List,
      closeBeforePress: true,
      onPress: () => actions.navigateFromHostList(`${hostPath}/tasks`)
    },
    {
      id: 'automations',
      label: t('hostScreen.hostScreenHeader.automations', 'Automations'),
      icon: CalendarClock,
      closeBeforePress: true,
      onPress: () => actions.navigateFromHostList(`${hostPath}/automations`)
    },
    {
      id: 'accounts',
      label: t('hostScreen.hostScreenHeader.accounts', 'Accounts'),
      icon: UserCircle,
      closeBeforePress: true,
      onPress: () => actions.navigateFromHostList(`${hostPath}/accounts`)
    },
    {
      id: 'usage',
      label: t('hostScreen.hostScreenHeader.usage', 'Usage'),
      icon: Gauge,
      disabled: disconnected,
      closeBeforePress: true,
      onPress: () => actions.navigateFromHostList(hostUsagePath(hostId))
    },
    ...(fleet
      ? [
          {
            id: 'fleet',
            label: t('hostScreen.hostScreenHeader.fleet', 'Fleet'),
            icon: Network,
            disabled: disconnected,
            closeBeforePress: true,
            onPress: () => actions.navigateFromHostList(`${hostPath}/fleet`)
          }
        ]
      : []),
    ...(mcpServers
      ? [
          {
            id: 'mcp-servers',
            label: t('hostScreen.hostScreenHeader.mcpServers', 'MCP servers'),
            icon: Server,
            closeBeforePress: true,
            onPress: () => actions.navigateFromHostList(`${hostPath}/mcp`)
          }
        ]
      : []),
    ...(listsBots
      ? [
          {
            id: 'shared-links',
            label: t('hostScreen.hostScreenHeader.sharedLinks', 'Shared links'),
            icon: Link,
            disabled: disconnected,
            closeBeforePress: true,
            onPress: () => setSharedLinksOpen(true)
          }
        ]
      : []),
    ...(floatingWorkspaceEnabled
      ? [
          {
            id: 'floating-workspace',
            label: t('hostScreen.hostScreenHeader.floatingWorkspace', 'Floating workspace'),
            icon: SquareTerminal,
            disabled: disconnected,
            closeBeforePress: true,
            onPress: actions.openFloatingWorkspace
          }
        ]
      : [])
  ]
  // Unlike the screens above, these work on the saved host, so they stay offered while disconnected.
  const hostGroup: ActionSheetAction[] = [
    hostEditAction(() => actions.navigateFromHostList(`${hostPath}/edit`), t),
    hostDiagnosticsAction(() => router.push({ pathname: '/connection-log', params: { hostId } }), t)
  ]
  return (
    <>
      <NavBar
        leading={
          <>
            <NavBarButton
              icon={ChevronLeft}
              accessibilityLabel={t('common.back', 'Back')}
              onPress={actions.leaveHost}
            />
            {embedded && onHideSidebar ? (
              <NavBarButton
                icon={PanelLeftClose}
                accessibilityLabel={t('hostScreen.hostScreenHeader.hideSidebar', 'Hide sidebar')}
                onPress={onHideSidebar}
              />
            ) : null}
          </>
        }
        title={hostDisplay.title}
        onTitlePress={openFleet}
        titleAccessibilityHint={
          openFleet
            ? t(
                'hostScreen.hostScreenHeader.openFleetHint',
                "Opens this computer's Fleet: its resources and workers"
              )
            : undefined
        }
        subtitle={<HostConnectionStatus controller={controller} withReconnect />}
        refreshing={showRefreshLine}
        trailing={
          <NavBarButton
            ref={moreRef}
            icon={MoreHorizontal}
            accessibilityLabel={t('hostScreen.hostScreenHeader.moreActions', 'More actions')}
            onPress={() => setMenuOpen(true)}
            active={menuOpen}
          />
        }
      />
      {!hidden ? (
        <PullDownMenu
          visible={menuOpen}
          anchorRef={moreRef}
          groups={[navigationGroup, hostGroup]}
          onClose={() => setMenuOpen(false)}
        />
      ) : null}
      {listsBots ? (
        <HostSharedLinksSheet
          controller={controller}
          visible={sharedLinksOpen}
          onClose={() => setSharedLinksOpen(false)}
        />
      ) : null}
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  // Right-aligned on the subtitle line, like a section's link.
  reconnect: {
    marginLeft: 'auto',
    minHeight: RECONNECT_TARGET,
    marginVertical: RECONNECT_OVERHANG,
    paddingHorizontal: spacing.md,
    marginRight: -spacing.md,
    justifyContent: 'center'
  },
  reconnectText: {
    ...type.buttonCompact,
    color: colors.accentBlue
  },
  redialing: { color: colors.textMuted }
}))
