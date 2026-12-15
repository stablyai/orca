// @protected-copy scope=file
import React from 'react'
import { DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DialogError } from '@/components/ui/dialog-parts'
import { useTranslate } from '@/i18n/use-translate'
import { handleScreenFormSubmitKey } from '@/lib/keyboard/screen-submit-shortcut'
import { cn } from '@/lib/class-names'
import { DEFAULT_BOT_AVATAR_COLOR } from '../../../../shared/bots/bot-avatar-color'
import type { NewBotDialogProps } from './new-bot-dialog-types'
import type { NewBotPicture } from './use-new-bot-picture'
import { useShareOrigin } from './sharing/NewBotFromShareParts'
import { pictureTintFor } from './avatar-picture-tint'

function NewBotTopBand({ band }: { band: string | null }): React.JSX.Element | null {
  if (band === null) {
    return null
  }
  const style: React.CSSProperties & { '--new-bot-band': string } = {
    '--new-bot-band': band
  }
  return (
    <div
      aria-hidden
      style={style}
      className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-20 bg-[linear-gradient(180deg,color-mix(in_srgb,var(--new-bot-band)_32%,transparent),transparent)] dark:bg-[linear-gradient(180deg,color-mix(in_srgb,var(--new-bot-band)_16%,transparent),transparent)]"
    />
  )
}

export function NewBotDialogForm({
  initialFocusRef,
  formRef,
  onCloseAutoFocus,
  origin,
  fromShare,
  picture,
  wide,
  creating,
  error,
  onChange,
  onSubmit,
  footer,
  children
}: Pick<NewBotDialogProps, 'origin' | 'fromShare'> & {
  initialFocusRef: React.RefObject<HTMLElement | null>
  formRef: React.RefObject<HTMLFormElement | null>
  onCloseAutoFocus: (event: Event) => void
  picture: NewBotPicture
  wide: boolean
  creating: boolean
  error?: string
  onChange: React.FormEventHandler<HTMLFormElement>
  onSubmit: (event: React.FormEvent<HTMLFormElement>) => Promise<void>
  footer: React.ReactNode
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const shownOrigin = useShareOrigin(fromShare) ?? origin
  const band = picture.shownUpload
    ? pictureTintFor(picture.shownUpload)
    : (picture.color ?? DEFAULT_BOT_AVATAR_COLOR)

  return (
    <DialogContent
      size="form"
      busy={creating}
      // Running someone else's instructions: a plugin theme never restyles it.
      surface={fromShare ? 'security' : undefined}
      showCloseButton
      className={cn(
        'max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] grid-rows-[auto_minmax(0,1fr)] overflow-hidden [&>[data-slot=dialog-close]]:top-5.5',
        wide && 'max-w-xl sm:max-w-xl'
      )}
      // Only a proposal's origin describes it; without one there is no description to point at.
      {...(shownOrigin ? {} : { 'aria-describedby': undefined })}
      onOpenAutoFocus={(event) => {
        event.preventDefault()
        initialFocusRef.current?.focus()
      }}
      onCloseAutoFocus={onCloseAutoFocus}
    >
      <NewBotTopBand band={band} />
      <DialogHeader>
        <DialogTitle>{t('bots.new.title', 'New bot')}</DialogTitle>
        {shownOrigin ? (
          <div className="max-h-[20dvh] overflow-y-auto scrollbar-sleek [overflow-wrap:anywhere]">
            <DialogDescription>{shownOrigin}</DialogDescription>
          </div>
        ) : null}
      </DialogHeader>
      <form
        ref={formRef}
        tabIndex={-1}
        className="flex min-h-0 flex-col gap-4 outline-none"
        onSubmit={(event) => void onSubmit(event)}
        onChange={onChange}
        onKeyDown={handleScreenFormSubmitKey}
      >
        <fieldset
          disabled={creating}
          className="-mx-5 -my-1 min-h-0 min-w-0 scroll-py-2 space-y-4 overflow-x-hidden overflow-y-auto px-5 py-1 scrollbar-sleek scrollbar-sleek-persistent mask-b-from-[calc(100%-0.25rem)]"
        >
          {children}
        </fieldset>
        {error ? (
          <div className="max-h-[25dvh] shrink-0 overflow-y-auto scrollbar-sleek [overflow-wrap:anywhere]">
            <DialogError>{error}</DialogError>
          </div>
        ) : null}
        {footer}
      </form>
    </DialogContent>
  )
}
