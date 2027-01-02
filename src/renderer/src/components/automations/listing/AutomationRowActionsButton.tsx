import React from 'react'
import { MoreHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

/** The ⋯ at a row's end: the trigger of the row's own menu. */
export function AutomationRowActionsButton(
  props: React.ComponentProps<typeof Button>
): React.JSX.Element {
  const t = useTranslate()
  return (
    <Button
      type="button"
      variant="ghost-muted"
      size="icon-toolbar"
      className="justify-self-end"
      aria-label={t(
        'auto.components.automations.AutomationListLocalRows.c92c9463c6',
        'Automation actions'
      )}
      onClick={(event) => event.stopPropagation()}
      {...props}
    >
      <MoreHorizontal className="size-4" />
    </Button>
  )
}

/** The ⋯ of a row in a selection of two or more: opens the selection's right-click menu under it. */
export function AutomationBatchActionsButton(): React.JSX.Element {
  return (
    <AutomationRowActionsButton
      aria-haspopup="menu"
      onClick={(event) => {
        event.stopPropagation()
        const { left, bottom } = event.currentTarget.getBoundingClientRect()
        event.currentTarget.dispatchEvent(
          new MouseEvent('contextmenu', {
            bubbles: true,
            cancelable: true,
            button: 2,
            clientX: left,
            clientY: bottom
          })
        )
      }}
    />
  )
}
