import React from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { cn } from '@/lib/class-names'

/** Says that the file list stops before the pull request does, with the way to the rest. */
export function PRFilesListingNotice({
  listed,
  total,
  prUrl,
  className
}: {
  listed: number
  total: number
  prUrl: string
  className?: string
}): React.JSX.Element | null {
  const t = useTranslate()
  if (listed >= total) {
    return null
  }
  return (
    <div
      className={cn(
        'flex shrink-0 items-center gap-1.5 border-b border-border py-1.5 text-xs text-muted-foreground',
        className
      )}
    >
      <span className="min-w-0 truncate">
        {t('auto.components.PullRequestPage.filesListed', 'Showing {{shown}} of {{total}} files.', {
          shown: listed,
          total
        })}
      </span>
      <Button
        type="button"
        variant="link-quiet"
        size="inlineText"
        onClick={(event) => openAppHttpLink(`${prUrl.replace(/\/$/, '')}/files`, { event })}
      >
        {t('auto.components.PullRequestPage.8ecda455a0', 'Open on GitHub')}
      </Button>
    </div>
  )
}
