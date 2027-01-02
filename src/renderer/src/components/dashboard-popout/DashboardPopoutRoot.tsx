import { useAppMenuPaste } from '@/hooks/clipboard/menu/useAppMenuPaste'
import { useAppMenuSelectionActions } from '@/hooks/app-commands/useAppMenuSelectionActions'
import { Badge } from '@/components/ui/badge'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { resolveTerminalLigaturesUseFontGsub } from '../../../../shared/terminal/appearance/terminal-ligatures'
import { AgentKanbanBoard } from '../dashboard/board/AgentKanbanBoard'
import { AgentDashboardSettingsMenu } from '../dashboard/settings/AgentDashboardSettingsMenu'
import { useDashboardSnapshot } from './snapshot/useDashboardSnapshot'
import { useAgentDashboardTelemetry } from '../dashboard/board/use-agent-dashboard-telemetry'
import { useDashboardPopoutCloseShortcut } from './use-dashboard-popout-close-shortcut'

export function DashboardPopoutRoot(): React.JSX.Element {
  const t = useTranslate()
  // The pop-out has no App shell to translate Edit-menu IPC into terminal ownership events.
  useAppMenuPaste()
  useAppMenuSelectionActions()
  useDashboardPopoutCloseShortcut()
  useAgentDashboardTelemetry('popout')
  const snapshot = useDashboardSnapshot()
  const usingLigaturesFallback = useAppStoreKey('settings', (settings) =>
    resolveTerminalLigaturesUseFontGsub(settings?.terminalLigatures)
  )

  return (
    <AgentKanbanBoard
      snapshot={snapshot}
      headerActions={
        <>
          {usingLigaturesFallback ? (
            <Badge
              variant="compactMuted"
              title={t(
                'dashboardPopout.ligaturesFallback.notice',
                'From font ligatures are unavailable in the pop-out window. Terminal previews use standard ligatures.'
              )}
            >
              {t('dashboardPopout.ligaturesFallback.badge', 'Standard ligatures')}
            </Badge>
          ) : null}
          <AgentDashboardSettingsMenu />
        </>
      }
    />
  )
}
