import React from 'react'
import { useTranslate } from '@/i18n/use-translate'

/** A diff side past the 10 MB read cap, or a remote diff past the connection's reply budget. */
export function DiffTooLargeNotice({
  forConnection = false
}: {
  forConnection?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex h-full items-center justify-center px-6 text-center">
      <div className="space-y-2">
        <div className="text-sm font-medium text-foreground">
          {t('editor.diffTooLarge.title', 'File too large to diff')}
        </div>
        <div className="text-xs text-muted-foreground">
          {forConnection
            ? t(
                'editor.diffTooLarge.connectionDetail',
                'This diff is too large to open over a remote connection.'
              )
            : t(
                'editor.diffTooLarge.detail',
                'One version of this file is over 10 MB, so Kairo doesn’t load it for a text diff.'
              )}
        </div>
      </div>
    </div>
  )
}
