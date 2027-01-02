import { useMemo } from 'react'
import { Text } from 'react-native'
import { FolderGit2 } from 'lucide-react-native'
import { CountBadge } from '../../components/feedback/CountBadge'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { formatTimeAgo } from '../../worktree/agent-lineage/agent-row-display'
import { useCachedHostWorktrees } from './use-cached-host-worktrees'
import { holdSessionLeave } from '../session-leave-guard'
import { otherWorkspaceRows } from './mobile-session-other-workspaces'
import { useOpenOtherWorkspace } from './use-open-other-workspace'
import type { MobileSessionSidebar } from './use-mobile-session-sidebar'
import {
  SIDEBAR_MARK_SIZE,
  SidebarLabel,
  SidebarRow,
  SidebarRowAsk,
  SidebarRowMark,
  SidebarRowText,
  sidebarRowStylesSheet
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
  const rowStyles = useThemedStyles(sidebarRowStylesSheet)
  const t = useMobileTranslation()
  const openWorkspace = useOpenOtherWorkspace(hostId)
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
            openWorkspace(row)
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
          <SidebarRowText title={row.name} unread={row.needsYou > 0} multiline>
            {row.needsYou > 0 ? (
              <SidebarRowAsk
                row={{
                  stateWord: row.stateWord,
                  askWord: row.askWord,
                  content: row.ask,
                  dotState: undefined
                }}
              />
            ) : null}
          </SidebarRowText>
          {row.needsYou > 0 ? (
            <CountBadge count={row.needsYou} />
          ) : row.activityAt !== null ? (
            <Text style={rowStyles.trailingMeta}>{formatTimeAgo(row.activityAt, now, t)}</Text>
          ) : null}
        </SidebarRow>
      ))}
    </>
  )
}
