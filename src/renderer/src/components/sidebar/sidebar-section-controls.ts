import { Bot, FolderClosed, MessagesSquare } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { selectBotsEnabled } from '@/lib/bots-enabled'
import { appStoreActions } from '@/store/actions'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { SIDEBAR_SECTIONS_ID, sidebarSectionVisibility } from './sidebar-section-visibility'

export function openSidebarSectionsSettings(): void {
  appStoreActions.openSettingsPage()
  appStoreActions.openSettingsTarget({
    pane: 'appearance',
    repoId: null,
    sectionId: SIDEBAR_SECTIONS_ID,
    focusFirstControl: true
  })
}

export function useSidebarSectionControls(
  settings: GlobalSettings | null,
  update: (patch: Partial<GlobalSettings>) => void
) {
  const t = useTranslate()
  const botsEnabled = useAppStoreFields(['settings', 'orcaProfileAuthStatus'], selectBotsEnabled)
  const { projects, bots, threads } = sidebarSectionVisibility(settings, botsEnabled)
  return {
    projects: {
      icon: FolderClosed,
      label: t('settings.sidebarSections.projects', 'Projects and workspaces'),
      description: undefined,
      checked: projects,
      disabled: !bots && !threads,
      onChange: (checked: boolean) => update({ showProjectsSection: checked })
    },
    bots: {
      icon: Bot,
      label: t('bots.section.title', 'Bots'),
      description: !botsEnabled
        ? t('settings.sidebarSections.botsUnavailable', 'Bots are turned off.')
        : undefined,
      checked: bots,
      disabled: !botsEnabled || (!projects && !threads),
      onChange: (checked: boolean) => update({ showBotsSection: checked })
    },
    threads: {
      icon: MessagesSquare,
      label: t('threads.title', 'Threads'),
      description: !settings?.experimentalThreadsView
        ? t(
            'settings.sidebarSections.threadsUnavailable',
            'Turn on Threads view in Experimental settings to show it here.'
          )
        : undefined,
      checked: threads,
      disabled: !settings?.experimentalThreadsView || (!projects && !bots),
      onChange: (checked: boolean) => update({ showThreadsSection: checked })
    }
  }
}
