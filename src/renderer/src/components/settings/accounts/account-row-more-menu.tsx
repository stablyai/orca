import { useRef, useState } from 'react'
import {
  Cloud,
  Link,
  Loader2,
  LogIn,
  MoreHorizontal,
  Pause,
  Pencil,
  Play,
  Trash2
} from 'lucide-react'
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
import type { OrcaCloudAccountAgent } from '../../../../../shared/orca-cloud-agents/orca-cloud-agents-wire'
import { useUseInOrcaCloud } from '../agent-accounts/use-in-orca-cloud'

export function AccountRowMoreMenu({
  accountLabel,
  rename,
  signInAgain,
  copySignInLink,
  pause,
  orcaCloud,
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
  pause?: {
    paused: boolean
    disabled: boolean
    onToggle: () => void
  }
  /** Claude and Codex: in Orca Cloud builds, "Use in Orca Cloud" starts Orca Cloud's own sign-in
   *  for the agent (use-in-orca-cloud.ts); hidden for another host's accounts. */
  orcaCloud?: { agent: OrcaCloudAccountAgent; isRemoteAccountScope: boolean }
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
  const useInOrcaCloud = useUseInOrcaCloud(
    orcaCloud?.agent ?? 'claude',
    !orcaCloud || orcaCloud.isRemoteAccountScope
  )

  if (!rename && !signInAgain && !copySignInLink && !pause && !useInOrcaCloud && !remove) {
    return null
  }

  const allDisabled =
    (!rename || rename.disabled || rename.pending) &&
    (!signInAgain || signInAgain.disabled || signInAgain.pending) &&
    (!copySignInLink || copySignInLink.disabled) &&
    (!pause || pause.disabled) &&
    !useInOrcaCloud &&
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
        {signInAgain ? (
          <DropdownMenuItem
            disabled={signInAgain.disabled || signInAgain.pending}
            onSelect={signInAgain.onSignInAgain}
          >
            {signInAgain.pending ? (
              <Loader2 className="size-3.5 animate-spin" />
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
        {useInOrcaCloud ? (
          <DropdownMenuItem onSelect={useInOrcaCloud.onUse}>
            <Cloud className="size-3.5" />
            {t('settings.agentAccounts.useInCloud.action', 'Use in Orca Cloud')}
          </DropdownMenuItem>
        ) : null}
        {(rename || signInAgain || copySignInLink || pause || useInOrcaCloud) && remove ? (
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
