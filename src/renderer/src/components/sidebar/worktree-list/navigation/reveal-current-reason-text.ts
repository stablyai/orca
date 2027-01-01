import type { Translate } from '@/i18n/use-translate'
import type { SidebarRevealNoneReason } from '#shared/sidebar-list/sidebar-reveal-target'
import { sidebarListTitle } from '../../use-sidebar-list-title'

/** Why Reveal current can't act: the button's tooltip and the shortcut's toast. */
export function revealCurrentReasonText(
  reason: SidebarRevealNoneReason,
  threadListOnly: boolean,
  t: Translate
): string {
  switch (reason) {
    case 'no-workspace':
      return t('sidebar.revealCurrent.noWorkspace', 'Nothing is open')
    case 'full-page-view':
      return t('sidebar.revealCurrent.fullPageView', 'This page has no row in the sidebar')
    case 'archived':
      return t('sidebar.revealCurrent.archived', 'Archived workspaces aren’t listed in the sidebar')
    case 'projects-hidden':
      return t(
        'sidebar.revealCurrent.projectsHidden',
        'Show {{section}} to reveal this workspace',
        { section: sidebarListTitle(threadListOnly, t) }
      )
    case 'bots-off':
      return t(
        'sidebar.revealCurrent.botsOff',
        'Bots aren’t shown in the sidebar, so this bot isn’t listed'
      )
    case 'bot-hidden':
      return t('sidebar.revealCurrent.botHidden', 'This bot is paused and hidden by Bot options')
  }
}
