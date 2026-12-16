import React from 'react'
import { SectionCollapseAllButton } from '@/components/sidebar/worktree-list/controls/SectionCollapseAllButton'
import { useTranslate } from '@/i18n/use-translate'
import type { BotCollapseAll } from './use-bot-collapse-all'

const TOGGLE_ATTRIBUTES = { 'data-bots-collapse-toggle': '' } as const

export function BotsCollapseAllButton({
  collapseAll
}: {
  collapseAll: BotCollapseAll
}): React.JSX.Element {
  const t = useTranslate()
  return (
    // A narrow header keeps this action in Bot options so the section title still fits.
    <span className="relative flex @max-[12rem]/bots-sidebar:hidden">
      <SectionCollapseAllButton
        allCollapsed={collapseAll.allCollapsed}
        onToggle={collapseAll.toggle}
        collapseLabel={t('bots.section.collapseAll', 'Collapse all bots')}
        expandLabel={t('bots.section.expandAll', 'Expand all bots')}
        toggleAttributes={TOGGLE_ATTRIBUTES}
      />
    </span>
  )
}
