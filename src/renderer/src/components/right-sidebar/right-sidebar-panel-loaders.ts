import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import type { ActiveRightSidebarTab } from '#shared/ui-chrome/ui-chrome-types'

export const rightSidebarPanelLoaders = {
  explorer: () => import('./file-explorer/panel/FileExplorer'),
  folderSourceControl: () => import('./folder-workspaces/FolderWorkspaceSourceControlPanel'),
  sourceControl: () => import('./source-control/panel/SourceControl'),
  checks: () => import('./checks-panel/ChecksPanel'),
  ports: () => import('./ports/PortsPanel'),
  vault: () => import('./ai-vault/panel/AiVaultSidebarPanel'),
  workspaces: () => import('./folder-workspaces/FolderWorkspaceWorktreesPanel'),
  prChecks: () => import('./hosted-review/folder-checks/FolderWorkspacePrChecksPanel'),
  botActivity: () => import('../bots/panel/BotActivityPanel'),
  botConnectors: () => import('../bots/connectors/BotConnectorsPanel'),
  botChats: () => import('../bots/chats/BotChatsPanel'),
  botPeople: () => import('../bots/people/BotPeoplePanel'),
  botGroupManagement: () => import('../bots/groups/BotGroupManagementTab')
} as const

export const FileExplorer = lazyWithPreload(rightSidebarPanelLoaders.explorer)

/** Start loading the active panel chunk in parallel with the right sidebar shell to avoid a 2-stage waterfall. */
export function preloadRightSidebarPanel(
  tab: ActiveRightSidebarTab,
  isFolderWorkspace: boolean
): void {
  const ignore = (): void => undefined
  switch (tab) {
    case 'explorer':
      FileExplorer.preload()
      break
    case 'source-control':
      void (
        isFolderWorkspace
          ? rightSidebarPanelLoaders.folderSourceControl()
          : rightSidebarPanelLoaders.sourceControl()
      ).catch(ignore)
      break
    case 'checks':
      void rightSidebarPanelLoaders.checks().catch(ignore)
      break
    case 'ports':
      void rightSidebarPanelLoaders.ports().catch(ignore)
      break
    case 'vault':
      void rightSidebarPanelLoaders.vault().catch(ignore)
      break
    case 'workspaces':
      void rightSidebarPanelLoaders.workspaces().catch(ignore)
      break
    case 'pr-checks':
      void rightSidebarPanelLoaders.prChecks().catch(ignore)
      break
    case 'bot-activity':
      void rightSidebarPanelLoaders.botActivity().catch(ignore)
      break
    case 'bot-connectors':
      void rightSidebarPanelLoaders.botConnectors().catch(ignore)
      break
    case 'bot-chats':
      void rightSidebarPanelLoaders.botChats().catch(ignore)
      break
    case 'bot-people':
      void rightSidebarPanelLoaders.botPeople().catch(ignore)
      break
    case 'bot-group-management':
      void rightSidebarPanelLoaders.botGroupManagement().catch(ignore)
      break
    case 'bot-automations':
    default:
      break
  }
}
