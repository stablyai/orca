// @protected-copy: drawn inside the security-surface setup dialog
import React from 'react'
import { Loader2 } from 'lucide-react'
import { DialogDisclosure } from '@/components/ui/dialog-parts'
import { useTranslate } from '@/i18n/use-translate'

export function TeamsProgressLine({
  muted = false,
  children
}: {
  muted?: boolean
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <p
      role="status"
      data-muted={muted}
      className="flex items-center gap-2 text-sm data-[muted=true]:text-muted-foreground"
    >
      <Loader2 className="size-4 shrink-0 animate-spin" />
      {children}
    </p>
  )
}

/** What stopped, what to do about it, and the code under Details. */
export function TeamsProblem({
  headline,
  next,
  code
}: {
  headline: string
  next: string
  code?: string
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <div className="space-y-1">
        <p role="alert" className="text-sm text-destructive">
          {headline}
        </p>
        <p className="text-sm text-muted-foreground">{next}</p>
      </div>
      {code ? (
        <DialogDisclosure label={t('bots.teams.setup.details', 'Details')} variant="code">
          <p className="break-all select-text">{code}</p>
        </DialogDisclosure>
      ) : null}
    </>
  )
}
