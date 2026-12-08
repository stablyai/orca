import { useMemo } from 'react'
import { Text } from 'react-native'
import { FolderGit2 } from '../../components/icons/app-icons'
import { NavBarBadge } from '../../components/nav-bar/NavBarButton'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { formatTimeAgo } from '../../worktree/agent-lineage/agent-row-display'
import { useCachedHostWorktrees } from './use-cached-host-worktrees'
import { useNavigation } from 'expo-router'
import {
  HOST_SESSION_ROUTE,
  type HostStackPopAction,
  type HostStackSetParamsAction
} from '../../navigation/host-stack-navigation'
import { useRouteHandoff } from '../../navigation/route-handoff'
import {
  hostStackOf,
  showsSession,
  stringParams,
  type StackNavigation
} from '../agent-launch/launched-agent-opener'
import { BRIDGE_OPEN_INTENT_ROUTE_PARAM } from '../../mobile-web-shell/bridge/page-lifecycle/bridge-route-update'
import { nextPaneIntent, SESSION_PANE_INTENT_PARAM } from '../session-pane-intent'
import { holdSessionLeave } from '../session-leave-guard'
import { otherWorkspaceRows } from './mobile-session-other-workspaces'
import type { MobileSessionSidebar } from './use-mobile-session-sidebar'
import {
  SIDEBAR_MARK_SIZE,
  SidebarLabel,
  SidebarRow,
  SidebarRowAsk,
  SidebarRowMark,
  SidebarRowText
} from './MobileSessionSidebarRow'

/** Three other workspaces at the sidebar's foot, a waiting one first; a tap lands on the waiting tab. */
export function MobileSessionOtherWorkspaces({
  hostId,
  worktreeId,
  now,
  sidebar
}: {
  hostId: string
  worktreeId: string
  now: number
  sidebar: MobileSessionSidebar
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const router = useRouteHandoff()
  const navigation = useNavigation<
    StackNavigation & { dispatch: (action: HostStackPopAction | HostStackSetParamsAction) => void }
  >()
  const worktrees = useCachedHostWorktrees(hostId)
  // Ranked when the catalog changes, not every minute: the clock only moves the times on the rows.
  const rows = useMemo(
    () => otherWorkspaceRows(worktrees ?? [], worktreeId, now, t),
    [worktrees, worktreeId, t]
  )
  if (rows.length === 0) {
    return null
  }
  return (
    <>
      <SidebarLabel title={t('session.sidebar.otherWorkspaces', 'Other workspaces')} />
      {rows.map((row) => (
        <SidebarRow
          key={row.worktreeId}
          accessibilityLabel={[row.name, row.stateWord, row.ask].filter(Boolean).join(', ')}
          opensPage
          onPress={() => {
            if (holdSessionLeave()) {
              return
            }
            // Its Back claim would otherwise outlive this session going under the pushed one.
            if (!sidebar.docked) {
              sidebar.close()
            }
            // A workspace already under this one is gone back to, as the shell does, so it is never mounted twice.
            const host = hostStackOf(navigation)
            const here = host.stack[host.current]
            const hostKey = here && stringParams(here).hostId
            const below =
              hostKey === undefined
                ? -1
                : host.stack.findLastIndex(
                    (entry, index) =>
                      index < host.current &&
                      entry.name === HOST_SESSION_ROUTE &&
                      showsSession(entry, {
                        hostId: hostKey,
                        worktreeId: row.worktreeId,
                        executionHost: undefined
                      })
                  )
            const entry = host.stack[below]
            if (entry?.key && here?.key && host.key) {
              if (row.paneKey) {
                navigation.dispatch({
                  type: 'SET_PARAMS',
                  target: host.key,
                  source: entry.key,
                  payload: {
                    params: {
                      paneKey: row.paneKey,
                      botItem: '',
                      [SESSION_PANE_INTENT_PARAM]: nextPaneIntent()
                    }
                  }
                })
              }
              navigation.dispatch({
                type: 'POP',
                payload: { count: host.current - below },
                target: host.key,
                source: here.key
              })
              return
            }
            const pane = row.paneKey ? `&paneKey=${encodeURIComponent(row.paneKey)}` : ''
            // Pushed so Back returns here.
            router.push(
              `/h/${encodeURIComponent(hostId)}/session/${encodeURIComponent(row.worktreeId)}?name=${encodeURIComponent(row.name)}${pane}&${BRIDGE_OPEN_INTENT_ROUTE_PARAM}=1`
            )
          }}
        >
          <SidebarRowMark
            state={undefined}
            mark={
              <FolderGit2
                size={SIDEBAR_MARK_SIZE - 2}
                color={colors.textSecondary}
                strokeWidth={2}
              />
            }
          />
          <SidebarRowText title={row.name} unread={row.needsYou > 0}>
            {row.needsYou > 0 ? (
              <SidebarRowAsk
                row={{ stateWord: row.stateWord, content: row.ask, dotState: undefined }}
              />
            ) : null}
          </SidebarRowText>
          {row.needsYou > 0 ? (
            <NavBarBadge
              count={row.needsYou}
              color={colors.agentQuestion}
              ringColor="transparent"
              style={styles.badge}
            />
          ) : row.activityAt !== null ? (
            <Text style={styles.time}>{formatTimeAgo(row.activityAt, now, t)}</Text>
          ) : null}
        </SidebarRow>
      ))}
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  badge: { position: 'relative', top: 0, right: 0 },
  time: {
    fontSize: 12,
    color: colors.textMuted,
    fontVariant: ['tabular-nums']
  }
}))
