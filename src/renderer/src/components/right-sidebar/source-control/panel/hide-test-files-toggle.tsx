import React from 'react'
import { FlaskConical, FlaskConicalOff } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { SourceControlHeaderIconButton } from './header-icon-button'
import type { SourceControlPanelActions } from './header-overflow-menu'

export function SourceControlHideTestFilesToggle({
  panelActions,
  className
}: {
  panelActions: Pick<SourceControlPanelActions, 'hasTestFiles'>
  className?: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const hideTestFiles = useAppStoreKey(
    'settings',
    (settings) => settings?.sourceControlHideTestFiles === true
  )
  // Icon and label show what a click does, like the view-mode toggle; kept while hiding so it can be undone.
  if (!panelActions.hasTestFiles && !hideTestFiles) {
    return null
  }
  return (
    <SourceControlHeaderIconButton
      icon={hideTestFiles ? FlaskConical : FlaskConicalOff}
      label={
        hideTestFiles
          ? t('auto.components.right.sidebar.SourceControl.showTestFilesTooltip', 'Show test files')
          : t('auto.components.right.sidebar.SourceControl.hideTestFiles', 'Hide test files')
      }
      onClick={() =>
        void useAppStore.getState().updateSettings({ sourceControlHideTestFiles: !hideTestFiles })
      }
      className={className}
    />
  )
}
