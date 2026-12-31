import { useRef, useState } from 'react'
import { Gauge, Link, LogIn, MoreHorizontal, Pencil, RedoDot, Trash2 } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { useTrackAccountAction } from './account-action-telemetry'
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

export function AccountRowMoreMenu({
  accountLabel,
  rename,
  signInAgain,
  copySignInLink,
  softCap,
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
  softCap?: {
    hasCap: boolean
    disabled: boolean
    onEdit: () => void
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
  const trackAction = useTrackAccountAction()
  // Prevent Radix from restoring focus to the trigger after Rename focuses the inline field.
  const openingRenameRef = useRef(false)

  if (!rename && !signInAgain && !copySignInLink && !softCap && !pause && !remove) {
    return null
  }

  const allDisabled =
    (!rename || rename.disabled || rename.pending) &&
    (!signInAgain || signInAgain.disabled || signInAgain.pending) &&
    (!copySignInLink || copySignInLink.disabled) &&
    (!softCap || softCap.disabled) &&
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
            onSelect={() => {
              trackAction('sign_in_again', 'menu')
              signInAgain.onSignInAgain()
            }}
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
          <DropdownMenuItem
            disabled={copySignInLink.disabled}
            onSelect={() => {
              trackAction('sign_in_again', 'menu')
              copySignInLink.onCopyLink()
            }}
          >
            <Link className="size-3.5" />
            {t('accounts.claude.copySignInLink', 'Copy sign-in link instead')}
          </DropdownMenuItem>
        ) : null}
        {softCap ? (
          <DropdownMenuItem disabled={softCap.disabled} onSelect={softCap.onEdit}>
            <Gauge className="size-3.5" />
            {softCap.hasCap
              ? t('accounts.softCap.menuEdit', 'Edit soft usage cap…')
              : t('accounts.softCap.menuAction', 'Soft usage cap…')}
          </DropdownMenuItem>
        ) : null}
        {pause ? (
          <DropdownMenuItem
            disabled={pause.disabled}
            onSelect={() => {
              trackAction(pause.paused ? 'resume' : 'pause', 'menu')
              pause.onToggle()
            }}
          >
            <RedoDot className="size-3.5" />
            {pause.paused
              ? t('accounts.pause.resumeSwitching', 'Resume automatic switching')
              : t('accounts.pause.pauseSwitching', 'Pause from automatic switching')}
          </DropdownMenuItem>
        ) : null}
        {(rename || signInAgain || copySignInLink || softCap || pause) && remove ? (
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
