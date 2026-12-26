import { type ComponentProps, useRef, useState } from 'react'
import { Link, LogIn, MoreHorizontal, RotateCw, Pause, Pencil, Play, Trash2 } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { Button } from '../../ui/button'
import { LoadingSpinner } from '../../ui/LoadingSpinner'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '../../ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'

export type AccountRowMenuItems = Pick<
  ComponentProps<typeof AccountRowMoreMenu>,
  'accountLabel' | 'reapply' | 'rename' | 'pause' | 'remove'
>

/** Signing in again: a button on the row when required, otherwise an item in its menu. */
export type AccountRowSignIn = {
  required: boolean
  disabled: boolean
  pending: boolean
  onSignIn: () => void
}

export function AccountRowMoreMenu({
  accountLabel,
  reapply,
  rename,
  signInAgain,
  copySignInLink,
  pause,
  remove,
  t = translate
}: {
  accountLabel: string
  /** Selects the account that is already active again. */
  reapply?: { disabled: boolean; pending?: boolean; onSelect: () => void }
  rename?: {
    disabled: boolean
    pending: boolean
    onRename: () => void
  }
  signInAgain?: {
    label: string
    disabled: boolean
    pending?: boolean
    onSignInAgain: () => void
  }
  copySignInLink?: {
    disabled: boolean
    onCopyLink: () => void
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

  if (!reapply && !rename && !signInAgain && !copySignInLink && !pause && !remove) {
    return null
  }

  const allDisabled =
    // Stays enabled while pending, so closing the menu can return focus to it.
    (!reapply || (reapply.disabled && !reapply.pending)) &&
    (!rename || rename.disabled || rename.pending) &&
    (!signInAgain || signInAgain.disabled || signInAgain.pending) &&
    (!copySignInLink || copySignInLink.disabled) &&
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
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost-muted-inset"
              size="icon-toolbar"
              disabled={allDisabled}
              aria-label={t('accounts.rowMenu.moreActionsFor', 'More actions for {{label}}', {
                label: accountLabel
              })}
              onClick={(event) => event.stopPropagation()}
            >
              <MoreHorizontal className="size-4" />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        {!open && (
          <TooltipContent side="top" sideOffset={4}>
            {t('accounts.rowMenu.moreActions', 'More actions')}
          </TooltipContent>
        )}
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
        {reapply && (
          <DropdownMenuItem
            disabled={reapply.disabled || reapply.pending}
            onSelect={reapply.onSelect}
          >
            {reapply.pending ? <LoadingSpinner className="size-3.5" /> : <RotateCw />}
            {t('accounts.directory.setActiveAgain', 'Set as active again')}
          </DropdownMenuItem>
        )}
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
        {signInAgain ? (
          <DropdownMenuItem
            disabled={signInAgain.disabled || signInAgain.pending}
            onSelect={signInAgain.onSignInAgain}
          >
            {signInAgain.pending ? (
              <LoadingSpinner className="size-3.5" />
            ) : (
              <LogIn className="size-3.5" />
            )}
            {signInAgain.label}
          </DropdownMenuItem>
        ) : null}
        {copySignInLink ? (
          <DropdownMenuItem disabled={copySignInLink.disabled} onSelect={copySignInLink.onCopyLink}>
            <Link className="size-3.5" />
            {t('accounts.claude.copySignInLink', 'Copy sign-in link instead')}
          </DropdownMenuItem>
        ) : null}
        {pause ? (
          <DropdownMenuItem disabled={pause.disabled} onSelect={pause.onToggle}>
            {pause.paused ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
            {pause.paused
              ? t('accounts.pause.resume', 'Resume account for auto switching')
              : t('accounts.pause.pause', 'Pause account from auto switching')}
          </DropdownMenuItem>
        ) : null}
        {(reapply || rename || signInAgain || copySignInLink || pause) && remove ? (
          <DropdownMenuSeparator />
        ) : null}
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
