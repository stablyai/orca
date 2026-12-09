import type { JSX } from 'react'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { INACTIVE_WORKSPACE_DAY_CHOICES } from '../../../../../../shared/workspace-view/inactive-workspace-visibility'
import { OptionChoiceSubmenu } from './OptionChoiceSubmenu'

/** "Inactive for  7 days ›": how long a workspace goes untouched before "Hide inactive" hides it. */
export function InactiveWorkspaceDaysOptionItem({
  preserveWorkspaceBoardOpen
}: {
  preserveWorkspaceBoardOpen: boolean
}): JSX.Element {
  const t = useTranslate()
  const days = useAppStore((s) => s.inactiveWorkspaceDays)
  const setDays = useAppStore((s) => s.setInactiveWorkspaceDays)
  const choices = INACTIVE_WORKSPACE_DAY_CHOICES.map((count) => ({
    id: String(count),
    label: t(
      'auto.components.sidebar.SidebarWorkspaceFilterSection.inactiveDays',
      '{{count}} days',
      {
        count,
        defaultValue_one: '{{count}} day'
      }
    ),
    description: null
  }))
  return (
    <OptionChoiceSubmenu
      label={t('auto.components.sidebar.SidebarWorkspaceFilterSection.inactiveFor', 'Inactive for')}
      choices={choices}
      value={String(days)}
      onChange={(next) => setDays(Number(next))}
      preserveWorkspaceBoardOpen={preserveWorkspaceBoardOpen}
    />
  )
}
