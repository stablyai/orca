import type React from 'react'
import { TriangleAlert } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'

/** Over checks a failed or refused read left on screen; the next successful read clears it. */
export function ChecksStaleNotice({ error }: { error: string | null }): React.JSX.Element {
  const t = useTranslate()
  // Why: always mounted, so screen readers announce the notice when a background read fails.
  return (
    <div role="status" aria-live="polite" aria-atomic="true">
      {error ? (
        <div className="flex items-start gap-2 border-b border-border bg-status-warning-background px-3 py-1.5 text-2xs">
          <TriangleAlert
            aria-hidden="true"
            className="mt-px size-3.5 shrink-0 text-status-warning"
          />
          <div className="min-w-0 flex-1">
            <p className="font-medium text-foreground">
              {t('checksPanel.staleChecksNotice', 'Checks may be out of date')}
            </p>
            <p className="max-h-24 overflow-y-auto scrollbar-sleek scrollbar-sleek-visible text-muted-foreground [overflow-wrap:anywhere]">
              {error}
            </p>
          </div>
        </div>
      ) : null}
    </div>
  )
}
