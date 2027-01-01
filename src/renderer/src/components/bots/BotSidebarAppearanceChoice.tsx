import { OptionChoiceSubmenu } from '@/components/sidebar/worktree-list/controls/OptionChoiceSubmenu'
import { useTranslate } from '@/i18n/use-translate'
import { setBotSidebarAppearance, useBotSidebarAppearance } from './bot-sidebar-appearance'

export function BotSidebarAppearanceChoice() {
  const t = useTranslate()
  const appearance = useBotSidebarAppearance()
  return (
    <OptionChoiceSubmenu
      label={t('bots.appearance.label', 'Appearance')}
      choices={[
        { id: 'classic', label: t('bots.appearance.classic', 'Classic'), description: null },
        { id: 'tree', label: t('bots.appearance.tree', 'Tree'), description: null }
      ]}
      value={appearance}
      onChange={setBotSidebarAppearance}
    />
  )
}
