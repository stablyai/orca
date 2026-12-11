// The Run-on picker's pinned "Manage hosts" row, which opens host settings.
import React from 'react'
import { Settings } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { COMBOBOX_MENU_ROW } from '../type-ahead/type-ahead-combobox-styles'

export function RunTargetManageHostsRow({
  armed,
  optionId,
  onArm,
  onSelect
}: {
  armed: boolean
  optionId: string
  onArm: () => void
  onSelect: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      role="option"
      id={optionId}
      aria-selected={armed}
      data-armed={armed || undefined}
      onMouseDown={(event) => event.preventDefault()}
      onMouseMove={onArm}
      onClick={onSelect}
      className={cn(COMBOBOX_MENU_ROW, armed && 'bg-accent text-accent-foreground')}
    >
      <span className="flex h-4 w-4 shrink-0 items-center justify-center">
        <Settings className="size-3.5 text-muted-foreground" />
      </span>
      <span className="truncate">
        {t('auto.components.NewWorkspaceComposerCard.manageHosts', 'Manage hosts')}
      </span>
    </div>
  )
}
