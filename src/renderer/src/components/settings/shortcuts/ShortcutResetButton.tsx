import React, { useState } from 'react'
import { RotateCcw } from 'lucide-react'
import type { KeybindingActionId } from '../../../../../shared/keybindings/types'
import { ResetWithUndoButton } from '../../reset-with-undo/ResetWithUndoButton'
import type { ResetOutcome } from '../../reset-with-undo/reset-undo-toast'
import { shortcutResetUndoKey } from './shortcut-reset-undo-key'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'

type ShortcutResetButtonProps = {
  actionId: KeybindingActionId
  title: string
  clearOnly: boolean
  dashboardOffStatusId: string
  dashboardOffLabel: string
  onResetAction: (actionId: KeybindingActionId, button: HTMLButtonElement) => ResetOutcome
}

export function ShortcutResetButton({
  actionId,
  title,
  clearOnly,
  dashboardOffStatusId,
  dashboardOffLabel,
  onResetAction
}: ShortcutResetButtonProps): React.JSX.Element {
  const t = useTranslate()
  const [tooltipOpen, setTooltipOpen] = useState(false)

  return (
    <Tooltip open={tooltipOpen} onOpenChange={setTooltipOpen}>
      <TooltipTrigger asChild>
        <ResetWithUndoButton
          variant="ghost-muted"
          size="icon-xs"
          aria-label={t(
            'auto.components.settings.ShortcutCommandBlock.07939d084e',
            'Reset {{value0}} to default',
            { value0: title }
          )}
          // Spread only while closed: an own undefined prop overrides Radix's TooltipTrigger aria-describedby.
          {...(clearOnly && !tooltipOpen ? { 'aria-describedby': dashboardOffStatusId } : {})}
          resetKey={shortcutResetUndoKey(actionId)}
          undoLabel={title}
          onReset={(event) => onResetAction(actionId, event.currentTarget)}
        >
          <RotateCcw className="size-3" />
        </ResetWithUndoButton>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {t('auto.components.settings.ShortcutCommandBlock.9b02917027', 'Reset to default')}
        {clearOnly ? <span className="sr-only"> — {dashboardOffLabel}</span> : null}
      </TooltipContent>
    </Tooltip>
  )
}
