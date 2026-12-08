import { useMemo, type ComponentType } from 'react'
import { Folder, GitBranch, ListChecks } from 'lucide-react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { prStateIcon } from '../../source-control/review/status/pr-state-token'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { CountBadge } from '../../ui/components/Badge'
import { Text } from '../../ui/components/Text'
import { ICON_STROKE } from '../../ui/icon'
import { View } from '../../ui/primitives'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import { prStateColor } from '../../worktree/row-presentation/WorktreeMetaGlyphs'
import { UNCACHED_LINKED_PR_STATE } from '../../../../src/shared/worktree/catalog/runtime-worktree-contracts'
import type { ActivePanel } from '../session-panel-host'
import type { MobileSessionController } from '../use-mobile-session-controller'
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

/** The workspace's places: a bot's Items, else Source control and Files; then Checks. */
export function MobileSessionSidebarPlaces({
  controller,
  sidebar
}: {
  controller: MobileSessionController
  sidebar: MobileSessionSidebar
}) {
  const colors = useUiColors()
  // PR state colours are the git domain's, kept on the old palette.
  const domainColors = useMobileColors()
  const t = useMobileTranslation()
  const {
    hostId,
    worktreeId,
    isFloatingWorkspaceRoute,
    itemsOnPhone,
    routeBot,
    openBotPanel,
    showChecksAction,
    canDockPanel,
    activePanel,
    handlePanelTap
  } = controller
  // The PR state from the host list's cached catalog, as the bar's source control button showed it.
  const worktrees = useCachedHostWorktrees(hostId)
  const pr = useMemo(
    () => worktrees?.find((row) => row.worktreeId === worktreeId)?.linkedPR ?? null,
    [worktrees, worktreeId]
  )
  const prState = pr && pr.state !== UNCACHED_LINKED_PR_STATE ? pr.state : null
  // An overlay sidebar closes before opening the place; a docked column stays open.
  const go = (open: () => void) => () => {
    if (!sidebar.docked) {
      sidebar.close()
    }
    open()
  }
  const panel = (key: Exclude<ActivePanel, null>, label: string, icon: Place['icon']) => ({
    key,
    label,
    icon,
    current: canDockPanel && activePanel === key,
    opensPage: !canDockPanel,
    onPress: go(() => handlePanelTap(key))
  })
  // A bot's home isn't a repository: its Items take Source control's place, and its Files are a tab there.
  const botItems = itemsOnPhone && routeBot
  const places: Place[] = [
    ...(botItems
      ? [
          {
            ...panel('items', t('session.header.items', 'Items'), ListChecks),
            badge: routeBot.needsYou,
            // Its list, read afresh; a docked one closes again as Files does.
            onPress: go(() =>
              canDockPanel && activePanel === 'items'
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
              color: prState ? prStateColor(prState, domainColors) : undefined
            }
          ]
        : []),
    ...(!isFloatingWorkspaceRoute && !botItems
      ? [panel('files', t('session.sidebar.files', 'Files'), Folder)]
      : []),
    ...(showChecksAction
      ? [panel('pr', t('session.headerMoreActionsSheet.checks', 'Checks'), ListChecks)]
      : [])
  ]
  if (places.length === 0) {
    return null
  }
  return (
    <View className="pt-3">
      {places.map((item) => (
        <SidebarRow
          key={item.key}
          accessibilityLabel={
            item.badge
              ? t('session.header.itemsNeedYou', 'Items, {{count}} need you', { count: item.badge })
              : item.label
          }
          current={item.current}
          opensPage={item.opensPage}
          onPress={item.onPress}
        >
          <View className="w-5 items-center">
            <item.icon
              size={SIDEBAR_MARK_SIZE}
              color={item.color ?? colors.foreground}
              strokeWidth={ICON_STROKE}
            />
          </View>
          {/* A place to go, not a thing in the list: the regular weight. */}
          <Text numberOfLines={1} className="flex-1">
            {item.label}
          </Text>
          {item.badge ? <CountBadge count={item.badge} tone="warning" /> : null}
        </SidebarRow>
      ))}
    </View>
  )
}
