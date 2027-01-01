import React from 'react'
import { Plus, Settings } from 'lucide-react'
import { COMBOBOX_MENU_ROW } from '@/components/new-workspace/type-ahead/type-ahead-combobox-styles'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'

/** Add and manage buttons below the list; they are not cmdk rows, so typing never filters them. */
export function AutomationProjectComboboxFooter({
  isAdding,
  onAddProject,
  onManageProjects,
  onPointerEnterAction
}: {
  isAdding: boolean
  onAddProject: () => void
  onManageProjects: () => void
  /** Lets the list drop its highlight while the pointer is on a button. */
  onPointerEnterAction: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      className="border-t border-border p-1"
      onKeyDown={(event) => {
        // cmdk's root turns Enter into a select of the highlighted row.
        if (event.key === 'Enter') {
          event.stopPropagation()
        }
      }}
    >
      <button
        type="button"
        disabled={isAdding}
        onClick={onAddProject}
        onMouseDown={(event) => event.preventDefault()}
        onMouseEnter={onPointerEnterAction}
        className={cn(
          COMBOBOX_MENU_ROW,
          'w-full text-left hover:bg-accent hover:text-accent-foreground disabled:pointer-events-none disabled:opacity-50'
        )}
      >
        <Plus className="size-3.5 text-muted-foreground" />
        <span>
          {isAdding
            ? t('auto.components.automations.AutomationProjectCombobox.adding', 'Adding project…')
            : t('auto.components.automations.AutomationProjectCombobox.addProject', 'Add project')}
        </span>
      </button>
      <button
        type="button"
        onClick={onManageProjects}
        onMouseDown={(event) => event.preventDefault()}
        onMouseEnter={onPointerEnterAction}
        className={cn(
          COMBOBOX_MENU_ROW,
          'w-full text-left hover:bg-accent hover:text-accent-foreground'
        )}
      >
        <Settings className="size-3.5 text-muted-foreground" />
        <span>
          {t('auto.components.new.workspace.ProjectCombobox.manageProjects', 'Manage projects')}
        </span>
      </button>
    </div>
  )
}
