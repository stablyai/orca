import type { Translate } from '@/i18n/use-translate'

/** Whether a name reads as one of the app rail's own entries, in the words those entries use. */
export function isOrcaRailName(name: string, t: Translate): boolean {
  const key = (text: string): string => text.replace(/\s+/g, ' ').trim().toLowerCase()
  return [
    t('appRail.workspaces', 'Workspaces'),
    t('appRail.activity', 'Activity'),
    t('auto.components.sidebar.SidebarNav.fee535205b', 'Tasks'),
    t('auto.components.sidebar.SidebarNav.f323383e9a', 'Automations'),
    t('auto.components.sidebar.SidebarNav.artifacts', 'Artifacts'),
    t('auto.components.sidebar.SidebarNav.skills', 'Skills'),
    t('auto.components.settings.PluginsSettingsSection.title', 'Plugins'),
    t('auto.components.sidebar.SidebarNav.1b5c41caee', 'Orca Mobile'),
    t('appRail.more', 'More'),
    t('appRail.customize', 'Customize'),
    t('sidebar.revealCurrent.label', 'Reveal current'),
    t('auto.components.sidebar.SidebarToolbar.49f62c5665', 'Workspace board'),
    t('appRail.account', 'Account'),
    t('auto.components.sidebar.SidebarSettingsHelpMenu.a428c25998', 'Settings')
  ].some((own) => key(own) === key(name))
}
