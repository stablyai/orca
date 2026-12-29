import { FolderClosed, MessagesSquare } from 'lucide-react'
import { BotFaceIcon } from '@/components/icons/BotFaceIcon'
import { useTranslate } from '@/i18n/use-translate'
import { selectBotsEnabled } from '@/lib/bots-enabled'
import { appStoreActions } from '@/store/actions'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { showsThreadListOnly } from '../../../../shared/settings/unified-sidebar-view'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { SIDEBAR_SECTIONS_ID, sidebarSectionVisibility } from './sidebar-section-visibility'
import { useSidebarListTitle } from './use-sidebar-list-title'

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
  const listTitle = useSidebarListTitle(showsThreadListOnly(settings))
  const botsEnabled = useAppStoreFields(['settings', 'orcaProfileAuthStatus'], selectBotsEnabled)
  const { projects, bots, threads } = sidebarSectionVisibility(settings, botsEnabled)
  return {
    projects: {
      icon: FolderClosed,
      label: listTitle,
      badge: undefined,
      description: undefined,
      checked: projects,
      disabled: !bots && !threads,
      onChange: (checked: boolean) =>
        update(
          settings?.experimentalUnifiedSidebar === true
            ? {
                unifiedSidebarView: { ...settings.unifiedSidebarView, showProjectsSection: checked }
              }
            : { showProjectsSection: checked }
        )
    },
    bots: {
      icon: BotFaceIcon,
      label: t('bots.section.title', 'Bots'),
      badge: undefined,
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
      badge: t('terminal.attentionDeprecated.badge', 'Experimental'),
      description: undefined,
      checked: threads,
      disabled: !projects && !bots,
      onChange: (checked: boolean) => update({ showThreadsSection: checked })
    }
  }
}
