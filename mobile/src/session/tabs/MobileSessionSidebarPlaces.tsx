import type { MobileSessionGroups } from '../mobile-session-groups'
import { useContext, useMemo, type ComponentType } from 'react'
import { Text, View } from 'react-native'
import { Folder, Gauge, GitBranch, ListChecks } from 'lucide-react-native'
import { CountBadge } from '../../components/feedback/CountBadge'
import { useFilesReadAhead } from '../../files/explorer/use-files-read-ahead'
import { MakeRoomContext } from '../../layout/list-fold'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useRouteHandoff } from '../../navigation/route-handoff'
import { hostUsagePath } from '../../fleet/host-usage-route'
import { useSourceControlPrefetch } from '../../source-control/changes/use-source-control-prefetch'
import { prStateIcon } from '../../source-control/review/status/pr-state-token'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { prStateColor } from '../../worktree/row-presentation/WorktreeMetaGlyphs'
import { splitWorktreeId } from '#shared/worktree/id'
import { UNCACHED_LINKED_PR_STATE } from '#shared/worktree/catalog/runtime-worktree-contracts'
import type { ActivePanel } from '../session-panel-host'
import { SIDEBAR_MARK_SIZE, SidebarRow } from './MobileSessionSidebarRow'
import { useCachedHostWorktrees } from './use-cached-host-worktrees'
import type { MobileSessionSidebar } from './use-mobile-session-sidebar'

type IconProps = { size?: number; color?: string; strokeWidth?: number }
type Place = {
  key: string
  label: string
  icon: ComponentType<IconProps>
  color?: string
  badge?: number
  current: boolean
  /** True when tapping pushes a page rather than docking beside the session. */
  opensPage: boolean
  onPress: () => void
}

export type MobileSessionSidebarPlacesController = Pick<
  MobileSessionGroups,
  'route' | 'connection' | 'screenLayout' | 'panelRoutes' | 'bot'
>

/** The workspace's places: a bot's Items, else Source control and Files; then Checks and Resources. */
export function MobileSessionSidebarPlaces({
  controller,
  sidebar
}: {
  controller: MobileSessionSidebarPlacesController
  sidebar: MobileSessionSidebar
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const router = useRouteHandoff()
  const { hostId, worktreeId, isFloatingWorkspaceRoute } = controller.route
  const { itemsOnPhone, routeBot, openBotPanel } = controller.bot
  const { showChecksAction, handlePanelTap } = controller.panelRoutes
  const { canDockPanel, canDockItems, activePanel } = controller.screenLayout
  // The PR state from the host list's cached catalog, as the bar's source control button showed it.
  const worktrees = useCachedHostWorktrees(hostId)
  const workspace = useMemo(
    () => worktrees?.find((row) => row.worktreeId === worktreeId),
    [worktrees, worktreeId]
  )
  const pr = workspace?.linkedPR ?? null
  const prState = pr && pr.state !== UNCACHED_LINKED_PR_STATE ? pr.state : null
  const makesRoom = useContext(MakeRoomContext) !== null
  // An overlay sidebar closes for a place that docks beside the session; a pushed page slides over it.
  const go = (canDock: boolean, open: () => void) => () => {
    if (!sidebar.docked && (canDock || makesRoom)) {
      sidebar.close()
    }
    open()
  }
  const panel = (
    key: Exclude<ActivePanel, null>,
    label: string,
    icon: Place['icon'],
    canDock = canDockPanel
  ) => ({
    key,
    label,
    icon,
    current: canDock && activePanel === key,
    opensPage: !canDock,
    onPress: go(canDock, () => handlePanelTap(key))
  })
  // A bot's home isn't a repository: its Items take Source control's place, and its Files are a tab there.
  const botItems = itemsOnPhone && routeBot
  const { client, connState } = controller.connection
  const asked = connState === 'connected' && !botItems ? client : null
  useSourceControlPrefetch(hostId, asked, worktreeId)
  useFilesReadAhead(
    hostId,
    isFloatingWorkspaceRoute ? null : asked,
    worktreeId,
    splitWorktreeId(worktreeId)?.worktreePath ?? workspace?.path
  )
  const places: Place[] = [
    ...(botItems
      ? [
          {
            ...panel('items', t('session.header.items', 'Items'), ListChecks, canDockItems),
            badge: routeBot.needsYou,
            // Its list, read afresh; a docked one closes again as Files does.
            onPress: go(canDockItems, () =>
              canDockItems && activePanel === 'items'
                ? handlePanelTap('items')
                : openBotPanel({ tab: 'items' })
            )
          }
        ]
      : !isFloatingWorkspaceRoute
        ? [
            {
              ...panel(
                'sourceControl',
                t('session.header.sourceControl', 'Source control'),
                pr ? prStateIcon(pr.state) : GitBranch
              ),
              color: prState ? prStateColor(prState, colors) : undefined
            }
          ]
        : []),
    ...(!isFloatingWorkspaceRoute && !botItems
      ? [panel('files', t('session.sidebar.files', 'Files'), Folder)]
      : []),
    ...(showChecksAction
      ? [panel('pr', t('session.headerMoreActionsSheet.checks', 'Checks'), ListChecks)]
      : []),
    // The workspace's host as Fleet › Resources shows it, this workspace marked.
    {
      key: 'resources',
      label: t('session.sidebar.resources', 'Resources'),
      icon: Gauge,
      current: false,
      opensPage: true,
      onPress: go(false, () => router.push(hostUsagePath(hostId, worktreeId)))
    }
  ]
  return (
    <View style={styles.places}>
      {places.map((item) => (
        <SidebarRow
          key={item.key}
          accessibilityLabel={
            item.badge
              ? t('session.header.itemsNeedYou', 'Items, {{count}} need you', {
                  count: item.badge,
                  defaultValue_one: 'Items, {{count}} needs you'
                })
              : item.label
          }
          current={item.current}
          opensPage={item.opensPage}
          onPress={item.onPress}
        >
          <View style={styles.icon}>
            <item.icon
              size={SIDEBAR_MARK_SIZE}
              color={item.color ?? colors.textPrimary}
              strokeWidth={1.75}
            />
          </View>
          <Text style={styles.label} numberOfLines={1}>
            {item.label}
          </Text>
          {item.badge ? <CountBadge count={item.badge} /> : null}
        </SidebarRow>
      ))}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  places: { paddingTop: spacing.xs },
  icon: { width: SIDEBAR_MARK_SIZE, alignItems: 'center' },
  // The tab rows' size at the settings weight: a place to go, not a thing in the list.
  label: { ...type.rowTitle, fontWeight: '400', flex: 1, color: colors.textPrimary }
}))
