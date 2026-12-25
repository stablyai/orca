import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-client'

export function ProjectGroupManagementItems({
  disabled,
  onRename,
  onDelete
}: {
  disabled?: boolean
  onRename: () => void
  onDelete: () => void
}) {
  const t = useTranslate()
  return (
    <>
      <DropdownMenuItem disabled={disabled} onSelect={onRename}>
        {t('auto.components.sidebar.WorktreeList.4d7b73658c', 'Rename group')}
      </DropdownMenuItem>
      {/* Another window may show only some of the group's projects. */}
      {!isSecondaryAppWindow() && (
        <DropdownMenuItem variant="destructive" disabled={disabled} onSelect={onDelete}>
          {t('auto.components.sidebar.WorktreeList.902115cdbe', 'Delete group')}
        </DropdownMenuItem>
      )}
    </>
  )
}
