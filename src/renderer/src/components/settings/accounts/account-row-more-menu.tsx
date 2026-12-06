import { useRef, useState } from 'react'
import { MoreHorizontal, Pause, Pencil, Play, Trash2 } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { Button } from '../../ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '../../ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'

export function AccountRowMoreMenu({
  accountLabel,
  rename,
  pause,
  remove,
  t = translate
}: {
  accountLabel: string
  rename?: {
    disabled: boolean
    pending: boolean
    onRename: () => void
  }
  pause?: {
    paused: boolean
    disabled: boolean
    onToggle: () => void
  }
  remove?: {
    label: string
    disabled: boolean
    onRemove: () => void
  }
  t?: Translate
}): React.JSX.Element | null {
  const [open, setOpen] = useState(false)
  // Prevent Radix from restoring focus to the trigger after Rename focuses the inline field.
  const openingRenameRef = useRef(false)

  if (!rename && !pause && !remove) {
    return null
  }

  const allDisabled =
    (!rename || rename.disabled || rename.pending) &&
    (!pause || pause.disabled) &&
    (!remove || remove.disabled)

  return (
    <DropdownMenu
      modal={false}
      open={open}
      onOpenChange={(nextOpen) => {
        if (nextOpen) {
          openingRenameRef.current = false
        }
        setOpen(nextOpen)
      }}
    >
      <Tooltip open={open ? false : undefined}>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost-muted"
              size="icon-xs"
              disabled={allDisabled}
              aria-label={t('accounts.rowMenu.moreActionsFor', 'More actions for {{label}}', {
                label: accountLabel
              })}
              onClick={(event) => event.stopPropagation()}
              className="size-[26px]"
            >
              <MoreHorizontal className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {t('accounts.rowMenu.moreActions', 'More actions')}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        align="end"
        onClick={(event) => event.stopPropagation()}
        onCloseAutoFocus={(event) => {
          if (!openingRenameRef.current) {
            return
          }
          openingRenameRef.current = false
          event.preventDefault()
        }}
      >
        {rename ? (
          <DropdownMenuItem
            disabled={rename.disabled || rename.pending}
            onSelect={() => {
              openingRenameRef.current = true
              rename.onRename()
            }}
          >
            <Pencil className="size-3.5" />
            {t('accounts.rename.action', 'Rename')}
          </DropdownMenuItem>
        ) : null}
        {pause ? (
          <DropdownMenuItem disabled={pause.disabled} onSelect={pause.onToggle}>
            {pause.paused ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
            {pause.paused
              ? t('accounts.pause.resume', 'Resume auto switching for this account')
              : t('accounts.pause.pause', 'Pause auto switching for this account')}
          </DropdownMenuItem>
        ) : null}
        {(rename || pause) && remove ? <DropdownMenuSeparator /> : null}
        {remove ? (
          <DropdownMenuItem
            variant="destructive"
            disabled={remove.disabled}
            onSelect={remove.onRemove}
          >
            <Trash2 className="size-3.5" />
            {remove.label}
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
