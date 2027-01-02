import { ExternalLink, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { openArtifactInBrowser } from './artifact-link-actions'
import type { PublishedArtifact } from './artifact-publish-flow'

export function ArtifactPublishedLinkPanel({
  shareUrl,
  justShared,
  copied,
  busy,
  publishing,
  onCopy,
  onUpdate,
  onStop,
  onManage
}: {
  /** Null while a first link is being made. */
  shareUrl: string | null
  justShared: PublishedArtifact | null
  copied: boolean
  busy: boolean
  publishing: boolean
  onCopy: () => void
  /** Absent once the link shows the current file, or while sharing is off. */
  onUpdate?: () => void
  /** Undoes a link made this visit, so it skips the delete confirmation. */
  onStop?: () => void
  onManage: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const openLabel = t('auto.components.artifacts.ArtifactPublishedLinkPanel.openLink', 'Open link')
  const done = justShared !== null && !publishing

  const title = publishing
    ? t('auto.components.artifacts.ArtifactPublishedLinkPanel.publishing', 'Publishing…')
    : justShared === null
      ? t('auto.components.artifacts.ArtifactPublishedLinkPanel.shared', 'This file is shared')
      : justShared.change === 'created'
        ? t('auto.components.artifacts.ArtifactPublishedLinkPanel.live', 'Your link is live')
        : t(
            'auto.components.artifacts.ArtifactPublishedLinkPanel.updated',
            'Your link is up to date'
          )

  return (
    <>
      <div className="space-y-4 p-4">
        <div role="status">
          <h3 className="text-sm font-semibold">{title}</h3>
          <p className="text-xs leading-5 text-muted-foreground">
            {done && justShared.copied
              ? t(
                  'auto.components.artifacts.ArtifactPublishedLinkPanel.copiedDescription',
                  'Copied. Anyone with the link can view it.'
                )
              : t(
                  'auto.components.artifacts.ArtifactPublishedLinkPanel.publicDescription',
                  'Anyone with the link can view it.'
                )}
          </p>
        </div>

        <div className="flex h-10 min-w-0 items-center gap-1 rounded-md border border-border bg-muted/30 pr-1 pl-3">
          {shareUrl ? (
            <p className="min-w-0 flex-1 truncate font-mono text-xs" title={shareUrl}>
              {shareUrl.replace(/^https?:\/\//, '')}
            </p>
          ) : (
            <span className="flex-1">
              <span className="block h-2 w-3/5 animate-pulse rounded-full bg-muted-foreground/25 motion-reduce:animate-none" />
            </span>
          )}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost-muted"
                size="icon-sm"
                disabled={!shareUrl}
                onClick={() => shareUrl && openArtifactInBrowser(shareUrl)}
                aria-label={openLabel}
              >
                <ExternalLink className="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={4}>
              {openLabel}
            </TooltipContent>
          </Tooltip>
          <Button type="button" size="sm" disabled={busy || !shareUrl} onClick={onCopy}>
            {/* Both labels share one grid cell, so swapping them never resizes the button. */}
            <span className="grid justify-items-center">
              <span className={cn('col-start-1 row-start-1', copied && 'invisible')}>
                {t('auto.components.artifacts.ArtifactPublishedLinkPanel.copy', 'Copy')}
              </span>
              <span className={cn('col-start-1 row-start-1', !copied && 'invisible')}>
                {t('auto.components.artifacts.ArtifactPublishedLinkPanel.copied', 'Copied')}
              </span>
            </span>
          </Button>
        </div>

        {onUpdate && !publishing ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-auto min-h-8 w-full whitespace-normal"
            disabled={busy}
            onClick={onUpdate}
          >
            <RefreshCw />
            {t(
              'auto.components.artifacts.ArtifactPublishedLinkPanel.updateAndCopy',
              'Update and copy link'
            )}
          </Button>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-1 border-t border-border/60 px-2 py-1.5">
        <Button type="button" variant="ghost-muted" size="xs" disabled={busy} onClick={onManage}>
          {t(
            'auto.components.artifacts.ArtifactPublishedLinkPanel.manage',
            'Manage shared artifacts'
          )}
        </Button>
        {onStop ? (
          <Button type="button" variant="ghost-muted" size="xs" disabled={busy} onClick={onStop}>
            {t('auto.components.artifacts.ArtifactPublishedLinkPanel.stop', 'Stop sharing')}
          </Button>
        ) : null}
      </div>
    </>
  )
}
