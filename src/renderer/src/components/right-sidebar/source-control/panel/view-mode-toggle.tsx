import React from 'react'
import { List, ListTree } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { SourceControlHeaderIconButton } from './header-icon-button'
import type { SourceControlPanelActions } from './header-overflow-menu'

export function SourceControlViewModeToggle({
  panelActions,
  className
}: {
  panelActions: Pick<
    SourceControlPanelActions,
    'sourceControlViewMode' | 'viewModeToggleDisabled' | 'onToggleViewMode'
  >
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  const isTree = panelActions.sourceControlViewMode === 'tree'
  return (
    <SourceControlHeaderIconButton
      icon={isTree ? List : ListTree}
      label={
        isTree
          ? t('auto.components.right.sidebar.SourceControl.a91f8e2b01', 'View as list')
          : t('auto.components.right.sidebar.SourceControl.b82e9f3c12', 'View as tree')
      }
      onClick={panelActions.onToggleViewMode}
      disabled={panelActions.viewModeToggleDisabled}
      className={className}
    />
  )
}
