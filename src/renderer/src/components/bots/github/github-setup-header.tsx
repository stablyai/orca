import React from 'react'
import { Minus, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DialogClose } from '@/components/ui/dialog'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'

/** "@login · Not you?" on one line; the login truncates, Not you? starts over with another account.
 *  `who` names every linked login when there are several, and then there is no Not you?. */
export function GitHubSignedInLine({
  who,
  onNotYou
}: {
  who: string
  onNotYou: (() => void) | null
}): React.JSX.Element {
  const t = useTranslate()
  const signedInAs = t('bots.connect.signedInAs', 'Signed in as {{who}}', { who })
  return (
    <span className="flex min-w-0 items-center gap-1 whitespace-nowrap">
      <Tooltip>
        <TooltipTrigger asChild>
          {/* Focusable so a truncated name opens its tooltip from the keyboard too. relative: the
              sr-only text is clipped here instead of widening the dialog. */}
          <span
            tabIndex={0}
            className="relative min-w-0 truncate rounded-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            <span aria-hidden>{who}</span>
            <span className="sr-only">{signedInAs}</span>
          </span>
        </TooltipTrigger>
        <TooltipContent side="bottom" className="max-w-72 break-words">
          {signedInAs}
        </TooltipContent>
      </Tooltip>
      {onNotYou ? (
        <>
          <span aria-hidden>·</span>
          <Button variant="link-muted" size="inlineInherit" onClick={onNotYou}>
            {t('bots.connect.notYou', 'Not you?')}
          </Button>
        </>
      ) : null}
    </span>
  )
}

/** The corner button: while setup waits on GitHub in the browser it minimizes to the pill, like Escape;
 *  otherwise it ends setup, like Cancel. */
export function GitHubSetupCorner({
  minimize,
  onEnd
}: {
  minimize: boolean
  onEnd: () => void
}): React.JSX.Element {
  const t = useTranslate()
  if (!minimize) {
    return (
      <Button
        variant="ghost"
        size="icon-xs"
        className="-my-1 -mr-1.5 shrink-0"
        aria-label={t('auto.components.ui.dialog.f26c4baeda', 'Close')}
        onClick={onEnd}
      >
        <X className="size-4" />
      </Button>
    )
  }
  const label = t('auto.components.ui.dialog.minimize', 'Minimize')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <DialogClose asChild>
          <Button
            variant="ghost"
            size="icon-xs"
            className="-my-1 -mr-1.5 shrink-0"
            aria-label={label}
          >
            <Minus className="size-3.5" />
          </Button>
        </DialogClose>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
