// Picture actions stay available for a retry while an error is visible.
import React from 'react'
import { ArrowDownToLine, Check, CircleAlert } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { BotAvatarIntakeError } from './bot-avatar-intake'
import type { BotAvatarIntakeLine } from './use-bot-avatar-intake'

/** An inline underlined action in the line, such as Undo. */
function LineAction({ className, ...props }: React.ComponentProps<'button'>): React.JSX.Element {
  return (
    <button
      type="button"
      {...props}
      className={cn(
        'rounded-sm underline decoration-current/40 underline-offset-2 outline-none hover:decoration-current focus-visible:ring-[3px] focus-visible:ring-ring/50',
        className
      )}
    />
  )
}

export function useIntakeErrorMessage(): (error: BotAvatarIntakeError) => string {
  const t = useTranslate()
  return (error) => {
    switch (error) {
      case 'motion_size':
        return t('bots.avatar.intake.motionSize', 'Use up to 2 MB total and 2000 px per side.')
      case 'too_big':
        return t('bots.avatar.intake.tooBig', 'That image is over 10 MB.')
      case 'type':
        return t('bots.avatar.intake.type', "Orca can't read that image. Try PNG or JPEG.")
      case 'motion_still':
        return t(
          'bots.avatar.intake.motionStill',
          "This animated PNG's still image isn't its first frame. Try a GIF or WebP."
        )
      case 'too_small':
        return t('bots.avatar.intake.tooSmall', 'Too small. Use an image at least 128 px.')
    }
  }
}

export function BotPictureIntakeLine({
  line,
  decide,
  onUndo,
  children
}: {
  line: BotAvatarIntakeLine
  /** Shown in place of the buttons while a picture waits. */
  decide?: React.ReactNode
  onUndo: () => void
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const errorMessage = useIntakeErrorMessage()
  return (
    <div className="mt-4 space-y-1 text-xs text-muted-foreground">
      <div className="flex min-h-8 flex-wrap items-center justify-center gap-1">
        {line.kind === 'drop'
          ? t('bots.avatar.intake.dropLine', 'Drop to use this image')
          : (decide ?? children)}
      </div>
      {line.kind === 'saved' ? (
        <div role="status" className="flex flex-wrap items-center justify-center gap-1.5">
          <Check className="size-3.5 shrink-0" />
          {t('bots.avatar.intake.saved', 'Picture updated')}
          <span aria-hidden>·</span>
          <LineAction onClick={onUndo}>{t('bots.avatar.intake.undo', 'Undo')}</LineAction>
        </div>
      ) : null}
      {line.kind === 'error' ? (
        <div role="alert" className="flex items-start justify-center gap-1.5 text-destructive">
          <CircleAlert className="mt-px size-3.5 shrink-0" />
          {errorMessage(line.error)}
        </div>
      ) : null}
    </div>
  )
}

/** Over the current face while a picture is dragged in: the drop target. */
export function BotPictureVeil(): React.JSX.Element {
  const t = useTranslate()
  return (
    <span className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 rounded-xl bg-background/60 text-xs font-medium text-foreground ring-[1.5px] ring-foreground/70 backdrop-blur-[2px] ring-inset">
      <ArrowDownToLine className="size-4" />
      {t('bots.avatar.intake.drop', 'Drop to use')}
    </span>
  )
}
