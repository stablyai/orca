import { useCallback } from 'react'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { AgentSubjectReadIntent } from '@/attention/agent-subject-read-actions'
import { revealDashboardAgent } from './navigation/reveal-dashboard-agent'
import { AgentKanbanBoard } from './board/AgentKanbanBoard'
import type { DashboardRevealAgentArgs as AgentRevealArgs } from '../../../../shared/agent-status/presentation/dashboard-snapshot'
import { AgentDashboardSettingsMenu } from './settings/AgentDashboardSettingsMenu'
import { useLiveDashboardSnapshot } from './snapshot/useLiveDashboardSnapshot'
import { useAgentDashboardTelemetry } from './board/use-agent-dashboard-telemetry'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import {
  DashboardCompanionSheet,
  type DashboardCompanionSheetBodyProps
} from './DashboardCompanionSheet'

/** Mount only while open to keep live snapshot derivation off the closed path. */
function AgentDashboardDrawerBody({
  onClose,
  onFocusHandoff,
  onMenuOpenChange
}: DashboardCompanionSheetBodyProps): React.JSX.Element {
  const snapshot = useLiveDashboardSnapshot()
  useAgentDashboardTelemetry('in_window')

  // Pop-out IPC rejects this renderer; in-window reads/reveals must use the store directly.
  const handleAckAgent = useCallback((paneKey: string, intent: AgentSubjectReadIntent) => {
    useAppStore.getState().acknowledgeAgents([paneKey], undefined, intent)
  }, [])
  const handleRevealAgent = useCallback(
    (args: AgentRevealArgs) => {
      if (revealDashboardAgent(args)) {
        onFocusHandoff()
      } else {
        onClose()
      }
    },
    [onClose, onFocusHandoff]
  )

  // Hand off to pop-out mode instead of retaining a drawer inconsistent with the setting.
  const handleSwitchToPopout = useCallback(() => {
    onFocusHandoff()
    void window.api.dashboard.openPopout?.()
  }, [onFocusHandoff])

  return (
    <AgentKanbanBoard
      snapshot={snapshot}
      // Let the companion sheet’s sidebar surface show through.
      containerClassName="h-full w-full bg-transparent"
      onAckAgent={handleAckAgent}
      onRevealAgent={handleRevealAgent}
      onDialogWorktreeChange={appStoreActions.setAgentDashboardDialogWorktreeId}
      onBrowserForeground={onFocusHandoff}
      onClose={onClose}
      headerActions={
        <AgentDashboardSettingsMenu
          onSwitchToPopout={handleSwitchToPopout}
          onOpenChange={onMenuOpenChange}
        />
      }
    />
  )
}

type AgentDashboardDrawerProps = {
  leftSidebarStyle?: React.CSSProperties
  statusBarVisible: boolean
}

/** Share the pop-out board in a non-modal sidebar companion sheet, leaving the rest of the app interactive. */
export function AgentDashboardDrawer({
  leftSidebarStyle,
  statusBarVisible
}: AgentDashboardDrawerProps): React.JSX.Element {
  const t = useTranslate()
  const open = useAppStoreKey('agentDashboardDrawerOpen')
  const setOpen = appStoreActions.setAgentDashboardDrawerOpen
  return (
    <DashboardCompanionSheet
      open={open}
      setOpen={setOpen}
      title={t('dashboardPopout.title', 'Agents')}
      leftSidebarStyle={leftSidebarStyle}
      statusBarVisible={statusBarVisible}
      Body={AgentDashboardDrawerBody}
    />
  )
}
