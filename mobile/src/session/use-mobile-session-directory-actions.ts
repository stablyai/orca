import { Folder } from 'lucide-react-native'
import type { ActionSheetAction } from '../components/sheets/ActionSheetModal'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useMobileStructuredSessionLaunchDirectory } from './native-chat/agent-session/use-mobile-structured-session-host-execution'
import type { MobileSessionTab } from './tabs/mobile-session-tabs'
import type { MobileSessionController } from './use-mobile-session-controller'

/** The open chat's or terminal's full folder, to read and copy. */
export function useMobileSessionDirectoryActions(
  controller: MobileSessionController,
  tab: MobileSessionTab | null
): ActionSheetAction[] {
  const t = useMobileTranslation()
  const sessionId = tab?.type === 'agent-session' ? tab.sessionId : null
  const startedIn = useMobileStructuredSessionLaunchDirectory({
    client: controller.client,
    sessionId,
    enabled: sessionId !== null
  })
  const workspace = controller.worktreePath
  const directory = startedIn ?? workspace
  if (!directory || (tab?.type !== 'agent-session' && tab?.type !== 'terminal')) {
    return []
  }
  const lines = [
    startedIn && workspace && startedIn !== workspace
      ? t('session.directory.startedIn', 'Chat started in {{path}}', { path: startedIn })
      : null,
    workspace
      ? t('session.directory.workspaceFolder', 'Workspace folder {{path}}', { path: workspace })
      : directory,
    t('session.directory.liveUntracked', 'Live directory isn’t tracked.')
  ]
  return [
    {
      id: 'copyDirectory',
      label: t('session.directory.copy', 'Copy working directory'),
      hint: lines.filter(Boolean).join('\n'),
      // Long paths wrap rather than clip: the full path is the point of the row.
      hintLines: 12,
      icon: Folder,
      onPress: () =>
        void controller.copyMarkdownText(
          directory,
          t('session.useMarkdownActions.pathCopied', 'Path copied')
        )
    }
  ]
}
