import React, { useRef } from 'react'
import { MoreHorizontal } from 'lucide-react'
import { Button } from '../../ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '../../ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'

type ShortcutRowMenuAction = {
  id: string
  label: string
  transfersFocus?: boolean
  onSelect: () => void
}

type ShortcutRowActionsMenuProps = {
  title: string
  canAppend: boolean
  canReset: boolean
  canDisable: boolean
  canRemove: boolean
  onAppend: () => void
  onReset: (button: HTMLButtonElement) => void
  onDisable: () => void
  onRemove: () => void
}

export function ShortcutRowActionsMenu({
  title,
  canAppend,
  canReset,
  canDisable,
  canRemove,
  onAppend,
  onReset,
  onDisable,
  onRemove
}: ShortcutRowActionsMenuProps): React.JSX.Element | null {
  const t = useTranslate()
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const pendingFocusTransferRef = useRef(false)

  const items: ShortcutRowMenuAction[] = []
  if (canAppend) {
    items.push({
      id: 'append',
      label: t('auto.components.settings.ShortcutCommandBlock.245c83af24', 'Add another shortcut'),
      transfersFocus: true,
      onSelect: onAppend
    })
  }
  if (canReset) {
    items.push({
      id: 'reset',
      label: t('auto.components.settings.ShortcutCommandBlock.9b02917027', 'Reset to default'),
      onSelect: () => {
        if (triggerRef.current) {
          onReset(triggerRef.current)
        }
      }
    })
  }
  if (canDisable) {
    items.push({
      id: 'disable',
      label: t('auto.components.settings.ShortcutCommandBlock.25e6e76618', 'Disable shortcut'),
      onSelect: onDisable
    })
  }
  if (canRemove) {
    items.push({
      id: 'remove',
      label: t('auto.components.settings.ShortcutRemoveButton.2a9588b1c2', 'Remove this binding'),
      onSelect: onRemove
    })
  }

  if (items.length === 0) {
    return null
  }

  return (
    <div className="mt-0.5 hidden shrink-0 transition-opacity @max-[416px]/shortcut-row:inline-flex can-hover:pointer-events-none can-hover:opacity-0 can-hover:group-hover/shortcut:pointer-events-auto can-hover:group-hover/shortcut:opacity-100 can-hover:group-focus-within/shortcut:pointer-events-auto can-hover:group-focus-within/shortcut:opacity-100 has-[[data-state=open]]:pointer-events-auto has-[[data-state=open]]:opacity-100">
      <DropdownMenu
        onOpenChange={(open) => {
          if (open) {
            pendingFocusTransferRef.current = false
          }
        }}
      >
        <DropdownMenuTrigger asChild>
          <Button
            ref={triggerRef}
            type="button"
            variant="ghost-muted"
            size="icon-xs"
            aria-label={t(
              'auto.components.skills.SkillRow.skillActions',
              'Actions for {{value0}}',
              { value0: title }
            )}
          >
            <MoreHorizontal className="size-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          onCloseAutoFocus={(event) => {
            // Appending a shortcut focuses the new recorder slot; don't pull focus back to the trigger.
            if (pendingFocusTransferRef.current) {
              pendingFocusTransferRef.current = false
              event.preventDefault()
            }
          }}
        >
          {items.map((action) => (
            <DropdownMenuItem
              key={action.id}
              onSelect={() => {
                if (action.transfersFocus) {
                  pendingFocusTransferRef.current = true
                }
                action.onSelect()
              }}
            >
              {action.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
