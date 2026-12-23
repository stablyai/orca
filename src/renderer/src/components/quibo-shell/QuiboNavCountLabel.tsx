import type React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { QuiboNavCount } from './quibo-nav-counts'

export function QuiboNavCountLabel({
  count: { value, partial }
}: {
  count: QuiboNavCount
}): React.JSX.Element {
  const t = useTranslate()
  const title =
    value === null
      ? t('quibo.shell.nav.countUnread', 'Could not be read')
      : partial
        ? t('quibo.shell.nav.countPartial', 'Some could not be read, so there may be more')
        : undefined
  return (
    <span
      data-quibo-nav-count=""
      title={title}
      className="shrink-0 text-xs text-muted-foreground tabular-nums"
    >
      <span aria-hidden={value === null}>{value ?? '–'}</span>
      {title ? <span className="sr-only">{title}</span> : null}
    </span>
  )
}
