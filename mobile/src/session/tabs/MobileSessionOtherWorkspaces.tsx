import { useMemo } from 'react'
import { Text } from 'react-native'
import { FolderGit2 } from 'lucide-react-native'
import { NavBarBadge } from '../../components/nav-bar/NavBarButton'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { formatTimeAgo } from '../../worktree/agent-lineage/agent-row-display'
import { useCachedHostWorktrees } from './use-cached-host-worktrees'
import { useRouteHandoff } from '../../navigation/route-handoff'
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
            const pane = row.paneKey ? `&paneKey=${encodeURIComponent(row.paneKey)}` : ''
            // Pushed so Back returns here; one already on the stack comes to the top rather than twice.
            router.push(
              `/h/${encodeURIComponent(hostId)}/session/${encodeURIComponent(row.worktreeId)}?name=${encodeURIComponent(row.name)}${pane}`,
              { dangerouslySingular: sameSession }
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

// A session is its workspace and execution host; paneKey and name only ride on the entry.
const sameSession = (_name: string, params: Record<string, unknown>) =>
  JSON.stringify([params.worktreeId, params.executionHost ?? ''])

const stylesSheet = themedStyleSheet((colors) => ({
  badge: { position: 'relative', top: 0, right: 0 },
  time: {
    fontSize: 12,
    color: colors.textMuted,
    fontVariant: ['tabular-nums']
  }
}))
