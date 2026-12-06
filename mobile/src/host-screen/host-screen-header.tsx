import { useRef, useState } from 'react'
import type { HostInstance } from 'react-native'
import {
  CalendarClock,
  Link,
  List,
  MoreHorizontal,
  PanelLeftClose,
  Server,
  SquareTerminal,
  UserCircle
} from 'lucide-react-native'
import type { ActionSheetAction } from '../components/sheets/ActionSheetModal'
import { hostDiagnosticsAction, hostEditAction } from '../host-list-action-sheet-actions'
import { NavBar } from '../components/nav-bar/NavBar'
import type { CollapsingTitle } from '../components/nav-bar/PageTitle'
import { IconButton } from '../ui/components/IconButton'
import { Menu } from '../ui/components/Menu'
import { Text } from '../ui/components/Text'
import { Pressable, View } from '../ui/primitives'
import { ConnectionDot } from '../home/home-row'
import { ChevronLeftGlyph } from '../ui/glyphs'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import { useRefreshHint } from '../query/refresh-hint'
import { triggerSelection } from '../platform/haptics/haptics'
import { useCalmConnectionState } from '../transport/connection/calm-connection-state'
import {
  isConnectionOutage,
  verdictDisplayLabel,
  type ConnectionVerdict
} from '../transport/connection/connection-health'
import { useHostOfflineBanner } from '../components/host-connection/HostOfflineBanner'
import { formatOfflineAsOfTime } from '../components/host-connection/offline-as-of-time'
import type { HostScreenController } from './use-host-screen-controller'
import { HostSharedLinksSheet } from './host-shared-links-sheet'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import { MCP_SERVERS_RUNTIME_CAPABILITY } from '../../../src/shared/mcp-servers/mcp-servers'
import { useRouteCapability } from '../worktree/execution-hosts/use-route-capability'

function isErrorVerdict(v: ConnectionVerdict): boolean {
  return isConnectionOutage(v) || v.kind === 'auth-failed'
}

/** The computer's one status line: under the page title, and under the bar title once scrolled.
 *  Offline, it says since when, and the page title's copy offers the one Reconnect. */
export function HostConnectionStatus({
  controller,
  withReconnect = false
}: {
  controller: HostScreenController
  /** The page title's line, which has room for Reconnect; the bar's stays one quiet line. */
  withReconnect?: boolean
}) {
  const t = useMobileTranslation()
  const uiLocale = useMobileUiLocale()
  const { client, catalog, connectionVerdict, connState, hostDisplay, lastConnectedAt } = controller
  // Why: a drop healed in a few seconds must not flash the host dot amber.
  const presentedConnState = useCalmConnectionState(connState, lastConnectedAt)
  const calmed = presentedConnState !== connState && !isErrorVerdict(connectionVerdict)
  const outage = isConnectionOutage(connectionVerdict)
  // When the shown rows were last live: the drop this document saw, else when they were read.
  const offlineAsOf =
    useHostOfflineBanner({
      client,
      connState,
      lastConnectedAt,
      outage,
      forceReconnect: null,
      hasData: true,
      asOf: catalog.readAt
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
          ? verdictDisplayLabel(connectionVerdict, t)
          : presentedConnState === 'connected'
            ? (hostDisplay.machineLine ??
              hostDisplay.descriptorLine ??
              t('connection.connectionHealth.connected', 'Connected'))
            : connectionVerdict.label
  // A list with nothing to show offers Reconnect in its own body instead.
  const shownRows = controller.feed
    ? controller.sectionsResult.sections.length
    : controller.displayWorktrees.length
  const reconnect = withReconnect && outage && shownRows > 0 ? controller.reconnect : null
  return (
    <View className="min-w-0 flex-1 flex-row items-center gap-1.5">
      {calmed ? (
        <ConnectionDot state={presentedConnState} />
      ) : (
        <ConnectionDot state={connState} verdict={connectionVerdict} />
      )}
      <Text
        variant={withReconnect ? 'subhead' : 'caption'}
        tone="muted"
        numberOfLines={1}
        className="shrink"
      >
        {statusText}
      </Text>
      {reconnect ? (
        // Right-aligned on the line, like a section's link; a 44 pt target that keeps the line's height.
        <Pressable
          className="-my-3 -mr-3 ml-auto min-h-11 justify-center px-3"
          onPress={() => {
            triggerSelection()
            reconnect()
          }}
          accessibilityRole="button"
        >
          {({ pressed }) => (
            <Text
              variant="subhead"
              weight="semibold"
              tone="brand"
              className={pressed ? 'opacity-85' : undefined}
            >
              {t('hostScreen.hostScreenHeader.reconnect', 'Reconnect')}
            </Text>
          )}
        </Pressable>
      ) : null}
    </View>
  )
}

export function HostScreenHeader({
  controller,
  collapsingTitle
}: {
  controller: HostScreenController
  /** Set when the list shows the host name as its PageTitle; the bar then shows it only once scrolled. */
  collapsingTitle?: CollapsingTitle
}) {
  const t = useMobileTranslation()
  const {
    actions,
    connState,
    embedded,
    floatingWorkspaceEnabled,
    hostId,
    hostDisplay,
    onHideSidebar,
    router
  } = controller
  const moreRef = useRef<HostInstance>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [sharedLinksOpen, setSharedLinksOpen] = useState(false)
  // The computer's own bot links, once it lists bots; a server's live under that server's account.
  const listsBots = controller.bots.some(
    (entry) => entry.kind === 'listed' && entry.hostId === LOCAL_EXECUTION_HOST_ID
  )
  const showRefreshLine = useRefreshHint(controller.catalog.revalidating)
  const disconnected = connState !== 'connected'
  // Only on a host that serves MCP servers; a host that hasn't answered yet lists nothing.
  const mcpServers = useRouteCapability(MCP_SERVERS_RUNTIME_CAPABILITY)
  const hostPath = `/h/${encodeURIComponent(hostId)}`

  const navigationGroup: ActionSheetAction[] = [
    {
      id: 'tasks',
      label: t('hostScreen.hostScreenHeader.tasks', 'Tasks'),
      icon: List,
      disabled: disconnected,
      closeBeforePress: true,
      onPress: () => actions.navigateFromHostList(`${hostPath}/tasks`)
    },
    {
      id: 'automations',
      label: t('hostScreen.hostScreenHeader.automations', 'Automations'),
      icon: CalendarClock,
      disabled: disconnected,
      closeBeforePress: true,
      onPress: () => actions.navigateFromHostList(`${hostPath}/automations`)
    },
    {
      id: 'accounts',
      label: t('hostScreen.hostScreenHeader.accounts', 'Accounts'),
      icon: UserCircle,
      disabled: disconnected,
      closeBeforePress: true,
      onPress: () => actions.navigateFromHostList(`${hostPath}/accounts`)
    },
    ...(mcpServers
      ? [
          {
            id: 'mcp-servers',
            label: t('hostScreen.hostScreenHeader.mcpServers', 'MCP servers'),
            icon: Server,
            disabled: disconnected,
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
      {/* Paper's Bar has no subtitle or refresh line: the bar that names the computer's status stays. */}
      <NavBar
        leading={
          <>
            <IconButton
              icon={ChevronLeftGlyph}
              accessibilityLabel={t('common.back', 'Back')}
              onPress={actions.leaveHost}
            />
            {embedded && onHideSidebar ? (
              <IconButton
                icon={PanelLeftClose}
                accessibilityLabel={t('hostScreen.hostScreenHeader.hideSidebar', 'Hide sidebar')}
                onPress={onHideSidebar}
              />
            ) : null}
          </>
        }
        title={hostDisplay.title}
        subtitle={<HostConnectionStatus controller={controller} />}
        refreshing={showRefreshLine}
        titleOpacity={collapsingTitle?.barTitleOpacity}
        dividerOpacity={collapsingTitle?.barDividerOpacity}
        trailing={
          <View ref={moreRef} collapsable={false}>
            <IconButton
              icon={MoreHorizontal}
              accessibilityLabel={t('hostScreen.hostScreenHeader.moreActions', 'More actions')}
              onPress={() => setMenuOpen(true)}
            />
          </View>
        }
      />
      <Menu
        visible={menuOpen}
        anchorRef={moreRef}
        groups={[navigationGroup, hostGroup]}
        onClose={() => setMenuOpen(false)}
      />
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
