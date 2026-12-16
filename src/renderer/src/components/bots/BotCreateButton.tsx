import React from 'react'
import { Button } from '@/components/ui/button'
import { ButtonKeyHint } from '@/components/ui/ButtonKeyHint'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { getScreenSubmitModifierLabel } from '@/lib/keyboard/screen-submit-shortcut'

export function BotCreateButton({
  busy,
  children,
  ...props
}: Omit<React.ComponentProps<typeof Button>, 'size' | 'variant'> & {
  busy?: boolean
}): React.JSX.Element {
  return (
    <Button size="sm" aria-busy={busy || undefined} {...props}>
      <span className="min-w-0 truncate text-xs">{children}</span>
      <span aria-hidden className="relative inline-flex shrink-0 items-center justify-center">
        <span
          className={
            busy ? 'inline-flex opacity-0 transition-opacity delay-200 duration-0' : 'inline-flex'
          }
        >
          <ButtonKeyHint modifierLabel={getScreenSubmitModifierLabel()} />
        </span>
        {busy ? (
          <span className="absolute inline-flex transition-opacity delay-200 duration-0 starting:opacity-0">
            <LoadingSpinner className="size-3.5" />
          </span>
        ) : null}
      </span>
    </Button>
  )
}
