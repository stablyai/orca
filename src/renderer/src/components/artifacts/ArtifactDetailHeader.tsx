import type { ReactNode } from 'react'
import { useNowSnapshot } from '@/lib/window-activity/use-now'
import { Globe, X } from 'lucide-react'
import type { ArtifactListItem } from '#shared/artifacts/artifacts'
import { formatBytesOneDecimal } from '#shared/text/format-bytes'
import { Button } from '@/components/ui/button'
import { ImagePreviewTooltipContent } from '@/components/ui/ImagePreviewTooltipContent'
import { Tooltip, TooltipTrigger } from '@/components/ui/tooltip'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { ArtifactActions } from './ArtifactActions'
import { formatArtifactExpiry, formatArtifactUpdatedAt } from './artifact-display-labels'

export function ArtifactDetailHeader({
  deleting,
  deleteDisabled,
  item,
  title,
  onClose,
  onDelete
}: {
  deleting: boolean
  deleteDisabled: boolean
  item: ArtifactListItem
  title: ReactNode
  onClose: () => void
  onDelete: (target: ArtifactListItem) => void
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  // Why: relative labels must tick while the drawer stays open, as RelativeTimeLabel does.
  const updatedLabel = useNowSnapshot(60_000, () =>
    formatArtifactUpdatedAt(item.artifact.updatedAt, t, intlLocale)
  )
  const expiryLabel = useNowSnapshot(60_000, () =>
    formatArtifactExpiry(item.artifact.expiresAt, t, intlLocale)
  )
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border/50 px-4 py-3">
      {/* Why: a floor rather than min-w-0 — otherwise the title truncates to nothing before the actions wrap. */}
      <div className="min-w-40 flex-1 space-y-0.5">
        {title}
        <div className="flex min-w-0 items-center gap-1.5">
          <Tooltip>
            <TooltipTrigger asChild>
              <Globe className="size-3 shrink-0 text-muted-foreground" />
            </TooltipTrigger>
            <ImagePreviewTooltipContent side="bottom" sideOffset={6}>
              {t(
                'auto.components.artifacts.ArtifactDetailHeader.publicLink',
                'Anyone with this link can view it'
              )}
            </ImagePreviewTooltipContent>
          </Tooltip>
          <span className="sr-only">
            {t(
              'auto.components.artifacts.ArtifactDetailHeader.publicLink',
              'Anyone with this link can view it'
            )}
          </span>
          <p className="truncate font-mono text-xs text-muted-foreground">{item.shareUrl}</p>
        </div>
        <p className="truncate text-[11px] text-muted-foreground">
          {updatedLabel} · {formatBytesOneDecimal(item.artifact.byteSize)} · {expiryLabel}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <ArtifactActions
          deleting={deleting}
          deleteDisabled={deleteDisabled}
          item={item}
          onDelete={onDelete}
        />
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={onClose}
          aria-label={t('auto.components.artifacts.ArtifactDetailHeader.close', 'Close')}
        >
          <X />
        </Button>
      </div>
    </div>
  )
}
