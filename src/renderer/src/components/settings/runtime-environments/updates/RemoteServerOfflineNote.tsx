import type React from 'react'
import { ChevronRight } from 'lucide-react'
import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

/** One short line per offline server; the raw connection error and its network hints stay behind Show details. */
export function RemoteServerOfflineNote({ error }: { error: string | null }): React.JSX.Element {
  const t = useTranslate()
  const [showDetails, setShowDetails] = useState(false)
  const detailId = useId()
  return (
    <div className="flex flex-col gap-1">
      <p className="text-xs text-muted-foreground">
        {t(
          'auto.components.settings.RemoteServerUpdateDialog.offlineSummary',
          'Orca couldn’t reach this server.'
        )}
      </p>
      {error ? (
        <>
          <Button
            type="button"
            variant="ghost-muted"
            size="xs"
            className="-ml-2 self-start"
            onClick={() => setShowDetails((prev) => !prev)}
            aria-expanded={showDetails}
            aria-controls={detailId}
          >
            <ChevronRight
              className={`size-3.5 transition-transform motion-reduce:transition-none ${showDetails ? 'rotate-90' : ''}`}
            />
            {showDetails
              ? t('auto.components.settings.RemoteServerUpdateDialog.hideDetails', 'Hide details')
              : t('auto.components.settings.RemoteServerUpdateDialog.showDetails', 'Show details')}
          </Button>
          {showDetails ? (
            <p
              id={detailId}
              className="scrollbar-sleek max-h-20 overflow-auto rounded-md bg-muted/40 px-3 py-2 font-mono text-xs leading-relaxed break-words text-muted-foreground"
            >
              {error}
            </p>
          ) : null}
        </>
      ) : null}
    </div>
  )
}
