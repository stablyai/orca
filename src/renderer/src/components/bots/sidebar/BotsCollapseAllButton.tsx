import React, { useLayoutEffect } from 'react'
import { selectWorkspaceListOpen } from '@/components/app-rail/app-rail-layout'
import { SectionCollapseAllButton } from '@/components/sidebar/worktree-list/controls/SectionCollapseAllButton'
import { useTranslate } from '@/i18n/use-translate'
import { useShortcutKeyComboDetails } from '@/lib/keyboard/useShortcutLabel'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { BotCollapseAll } from './use-bot-collapse-all'

export function BotsCollapseAllButton({
  collapseAll
}: {
  collapseAll: BotCollapseAll
}): React.JSX.Element {
  const t = useTranslate()
  const [shortcut] = useShortcutKeyComboDetails('sidebar.bots.toggleAllRows')
  const available = useAppStoreFields(
    ['activeModal', 'activeView', 'settings', 'appRailIntroStage', 'sidebarOpen'],
    (state) => state.activeModal === 'none' && selectWorkspaceListOpen(state)
  )
  const enabled = available && Boolean(shortcut)
  useLayoutEffect(() => {
    if (!enabled) {
      return
    }
    window.api.ui.setBotRowsShortcutAvailable(true)
    return () => window.api.ui.setBotRowsShortcutAvailable(false)
  }, [enabled])
  return (
    // Above the header's fold button, so it takes its own clicks.
    <span className="relative flex">
      <SectionCollapseAllButton
        allCollapsed={collapseAll.allCollapsed}
        onToggle={collapseAll.toggle}
        collapseLabel={t('bots.section.collapseAll', 'Collapse all bots')}
        expandLabel={t('bots.section.expandAll', 'Expand all bots')}
        shortcut={shortcut}
        toggleAttributes={{ 'data-bots-collapse-toggle': enabled ? 'bound' : '' }}
      />
    </span>
  )
}
