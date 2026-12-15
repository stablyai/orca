import { useId } from 'react'
import { Checkbox } from '@/components/ui/checkbox'
import { useTranslate } from '@/i18n/use-translate'

export function DeleteWorktreeKeepChildren({
  checked,
  canKeep,
  childrenChanged,
  disabled,
  onCheckedChange
}: {
  checked: boolean
  canKeep: boolean
  childrenChanged: boolean
  disabled: boolean
  onCheckedChange: (checked: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const blockerId = useId()
  const blocker = canKeep
    ? null
    : childrenChanged
      ? t(
          'worktree.delete.childrenChangedClearPreserve',
          'Child workspaces changed. Clear this option to review deletion.'
        )
      : t(
          'worktree.delete.nestedChildrenCannotBeKept',
          'Child workspace folders inside this workspace must be moved outside it before they can be kept.'
        )
  return (
    <div className="min-w-0 space-y-1">
      <label className="flex cursor-pointer items-center gap-2 whitespace-nowrap text-xs text-muted-foreground hover:text-foreground">
        <Checkbox
          checked={checked}
          disabled={disabled || (!canKeep && !checked)}
          aria-describedby={blocker ? blockerId : undefined}
          onCheckedChange={(value) => onCheckedChange(value === true)}
        />
        <span>{t('worktree.delete.keepChildren', 'Keep children')}</span>
      </label>
      {blocker ? (
        <p id={blockerId} className="text-xs text-muted-foreground">
          {blocker}
        </p>
      ) : null}
    </div>
  )
}
