import React from 'react'
import { Pin } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { appStoreActions } from '@/store/actions'
import { FilterToggleRow } from './FilterToggleRow'

/** Workspace options row that keeps each project's default branch at the top of its project. */
export function PinDefaultBranchToProjectRow(): React.JSX.Element {
  const t = useTranslate()
  const checked = useAppStore((s) => s.settings?.pinDefaultBranchToProject === true)
  return (
    <FilterToggleRow
      icon={<Pin className="size-3.5" />}
      label={t(
        'auto.components.sidebar.SidebarWorkspaceOptionsMenu.pinDefaultBranchToProject',
        'Pin default branch to project'
      )}
      checked={checked}
      onChange={(next) => void appStoreActions.updateSettings({ pinDefaultBranchToProject: next })}
    />
  )
}
