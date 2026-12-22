import { Bot, FolderClosed, MessagesSquare, Users } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { selectBotsEnabled } from '@/lib/bots-enabled'
import { appStoreActions } from '@/store/actions'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { SIDEBAR_SECTIONS_ID, sidebarSectionVisibility } from './sidebar-section-visibility'

export function openSidebarSectionsSettings(): void {
  appStoreActions.openSettingsTarget({
    pane: 'appearance',
    repoId: null,
    sectionId: SIDEBAR_SECTIONS_ID,
    focusFirstControl: true
  })
  appStoreActions.openSettingsPage()
}

export function useSidebarSectionControls(
  settings: GlobalSettings | null,
  update: (patch: Partial<GlobalSettings>) => void
) {
  const t = useTranslate()
  const botsEnabled = useAppStoreFields(['settings', 'orcaProfileAuthStatus'], selectBotsEnabled)
  const { projects, bots, botGroups, threads } = sidebarSectionVisibility(settings, botsEnabled)
  return {
    projects: {
      icon: FolderClosed,
      label: t('dashboard.sidebar.projects', 'Projects'),
      badge: undefined,
      description: undefined,
      checked: projects,
      disabled: !bots && !botGroups && !threads,
      onChange: (checked: boolean) => update({ showProjectsSection: checked })
    },
    bots: {
      icon: Bot,
      label: t('bots.section.title', 'Bots'),
      badge: undefined,
      description: !botsEnabled
        ? t('settings.sidebarSections.botsUnavailable', 'Bots are turned off.')
        : undefined,
      checked: bots,
      disabled: !botsEnabled || (!projects && !botGroups && !threads),
      onChange: (checked: boolean) => update({ showBotsSection: checked })
    },
    'bot-groups': {
      icon: Users,
      label: t('bots.groupsSection.title', 'Bot Groups'),
      badge: undefined,
      description: !botsEnabled
        ? t('settings.sidebarSections.botsUnavailable', 'Bots are turned off.')
        : undefined,
      checked: botGroups,
      disabled: !botsEnabled || (!projects && !bots && !threads),
      onChange: (checked: boolean) => update({ showBotGroupsSection: checked })
    },
    threads: {
      icon: MessagesSquare,
      label: t('threads.title', 'Threads'),
      badge: t('terminal.attentionDeprecated.badge', 'Experimental'),
      description: undefined,
      checked: threads,
      disabled: !projects && !bots && !botGroups,
      onChange: (checked: boolean) => update({ showThreadsSection: checked })
    }
  }
}
