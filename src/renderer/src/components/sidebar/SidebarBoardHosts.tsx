import React from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { selectBotsEnabled } from '@/lib/bots-enabled'
import { useAppStoreFields } from '@/store/use-app-store-keys'

const AgentDashboardSidebarHost = lazyWithRetry(
  () => import('../dashboard/sidebar/AgentDashboardSidebarHost')
)
const BotDashboardSidebarHost = lazyWithRetry(() => import('../bots/dashboard/BotDashboardDrawer'))

/** The Agent Dashboard's and the Bots board's sheets beside the sidebar; each loads only when on. */
export function SidebarBoardHosts({
  showAgentDashboard,
  botsShown,
  ...hostProps
}: {
  showAgentDashboard: boolean
  /** The Bots section shows (not Activity): only then can the Bots sheet open. */
  botsShown: boolean
  sidebarOpen: boolean
  workspaceBoardOpen: boolean
  closeWorkspaceBoard: () => void
  leftSidebarStyle?: React.CSSProperties
  statusBarVisible: boolean
}): React.JSX.Element {
  const botsEnabled = useAppStoreFields(['settings', 'orcaProfileAuthStatus'], selectBotsEnabled)
  return (
    <>
      {showAgentDashboard ? (
        <React.Suspense fallback={null}>
          <AgentDashboardSidebarHost {...hostProps} />
        </React.Suspense>
      ) : null}
      {botsEnabled ? (
        <React.Suspense fallback={null}>
          <BotDashboardSidebarHost boardShown={botsShown} {...hostProps} />
        </React.Suspense>
      ) : null}
    </>
  )
}
