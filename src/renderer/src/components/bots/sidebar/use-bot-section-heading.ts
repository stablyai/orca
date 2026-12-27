import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'

export function useBotSectionHeading(collapsed: boolean): { title: string; collapseLabel: string } {
  const t = useTranslate()
  const custom = useAppStoreKey('settings', (settings) => settings?.botSectionLabel?.trim())
  if (custom) {
    return {
      title: custom,
      collapseLabel: collapsed
        ? t('sidebar.projectsSection.expand', 'Expand {{title}}', { title: custom })
        : t('sidebar.projectsSection.collapse', 'Collapse {{title}}', { title: custom })
    }
  }
  return {
    title: t('bots.section.title', 'Bots'),
    collapseLabel: collapsed
      ? t('bots.section.expand', 'Expand Bots')
      : t('bots.section.collapse', 'Collapse Bots')
  }
}
