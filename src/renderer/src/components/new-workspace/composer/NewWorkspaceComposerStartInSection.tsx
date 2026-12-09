import React from 'react'
import { useTranslation } from 'react-i18next'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import type { NewWorkspaceTarget } from '../../../../../shared/repository/repo-types'

export function NewWorkspaceComposerStartInSection({
  value,
  onChange
}: {
  value: NewWorkspaceTarget
  onChange: (value: NewWorkspaceTarget) => void
}): React.JSX.Element {
  const { t } = useTranslation()
  const labelId = React.useId()
  return (
    <div className="min-w-0 space-y-1">
      <span id={labelId} className="text-xs font-medium text-muted-foreground">
        {t('auto.components.NewWorkspaceComposerCard.startIn', 'Start in')}
      </span>
      <ToggleGroup
        type="single"
        variant="segmented-card"
        value={value}
        aria-labelledby={labelId}
        onValueChange={(next) => {
          if (next === 'worktree' || next === 'main-checkout') {
            onChange(next)
          }
        }}
      >
        <ToggleGroupItem value="worktree">
          {t('auto.components.NewWorkspaceComposerCard.startInWorktree', 'New worktree')}
        </ToggleGroupItem>
        <ToggleGroupItem value="main-checkout">
          {t('auto.components.NewWorkspaceComposerCard.startInMainCheckout', 'Main checkout')}
        </ToggleGroupItem>
      </ToggleGroup>
    </div>
  )
}
