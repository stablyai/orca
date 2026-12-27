import { BotChatsSkeleton } from '../bots/chats/BotChatsSkeleton'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import type { ActiveRightSidebarTab } from '../../../../shared/ui-chrome/ui-chrome-types'

export function getRightSidebarTabLabel(
  tab: ActiveRightSidebarTab,
  t: ReturnType<typeof useTranslate>
): string {
  switch (tab) {
    case 'explorer':
      return t('auto.components.right.sidebar.index.explorer', 'Explorer')
    case 'source-control':
      return t('auto.components.right.sidebar.index.sourceControl', 'Source Control')
    case 'checks':
      return t('auto.components.right.sidebar.index.checks', 'Checks')
    case 'ports':
      return t('auto.components.right.sidebar.index.ports', 'Ports')
    case 'vault':
      return t('auto.components.right.sidebar.index.vault', 'AI Vault')
    case 'workspaces':
      return t('auto.components.right.sidebar.index.workspaces', 'Workspaces')
    case 'pr-checks':
      return t('auto.components.right.sidebar.index.prChecks', 'PR Checks')
    case 'tasks':
      return t('auto.components.right.sidebar.index.quickTasks', 'Tasks')
    case 'bot-activity':
      return t('bots.activity.title', 'Activity')
    case 'bot-connectors':
      return t('bots.connectors.title', 'Connectors')
    case 'bot-chats':
      return t('bots.chats.title', 'Chats')
    case 'bot-people':
      return t('bots.people.title', 'People')
    case 'bot-automations':
      return t('bots.automations.title', 'Automations')
    default:
      return ''
  }
}

/** Lightweight panel-specific loading state shared by cold sidebar open and panel tab switches. */
export function RightSidebarPanelLoadingState({
  tab,
  title
}: {
  tab: ActiveRightSidebarTab
  title?: string
}): React.JSX.Element {
  const t = useTranslate()
  if (tab === 'bot-chats') {
    return <BotChatsSkeleton toolbar />
  }
  const label = title ?? getRightSidebarTabLabel(tab, t)
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label={
        label
          ? t('rightSidebar.loadingNamedPanel', 'Loading {{panel}}…', { panel: label })
          : t('rightSidebar.loadingPanel', 'Loading panel…')
      }
      className="flex flex-1 flex-col items-center justify-center gap-2 px-4 text-xs text-muted-foreground"
    >
      <LoadingSpinner className="size-4" />
      {label ? <span>{label}</span> : null}
    </div>
  )
}
