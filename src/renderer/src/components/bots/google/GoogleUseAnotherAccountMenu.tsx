import React from 'react'
import { ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'

function Choice({ title, detail }: { title: string; detail: string }): React.JSX.Element {
  return (
    <span className="flex flex-col items-start gap-0.5 py-0.5">
      <span className="text-xs font-medium text-foreground">{title}</span>
      <span className="text-[11px] text-muted-foreground">{detail}</span>
    </span>
  )
}

/** Use another account: one already signed in here, a sign-in through the current Google app, or a new app first. */
export function GoogleUseAnotherAccountMenu({
  accounts,
  onUse,
  onSignIn,
  onNewApp,
  variant = 'outline',
  disabled,
  triggerRef
}: {
  /** Accounts signed in here that the bot can't use yet. */
  accounts?: readonly string[]
  onUse?: (email: string) => void
  /** Absent when no sign-in can finish from here: only a new app is offered. */
  onSignIn?: () => void
  onNewApp: () => void
  variant?: 'outline' | 'ghost'
  disabled?: boolean
  triggerRef?: React.Ref<HTMLButtonElement>
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button ref={triggerRef} type="button" size="sm" variant={variant} disabled={disabled}>
          {t('bots.google.useAnother', 'Use another account')}
          <ChevronDown />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-w-[calc(100vw-2rem)]">
        {accounts?.map((email) => (
          <DropdownMenuItem
            key={email}
            className="text-xs [overflow-wrap:anywhere]"
            onSelect={() => onUse?.(email)}
          >
            {email}
          </DropdownMenuItem>
        ))}
        {onSignIn ? (
          <DropdownMenuItem onSelect={onSignIn}>
            <Choice
              title={t('bots.google.useAnotherSignIn', 'Sign in with Google')}
              detail={t('bots.google.useAnotherSignInDetail', 'Uses your current Google app')}
            />
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem onSelect={onNewApp}>
          <Choice
            title={t('bots.google.setUpNewApp', 'Set up a new Google app')}
            detail={t(
              'bots.google.setUpNewAppDetail',
              'If your current app doesn’t work for this account or organization'
            )}
          />
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
