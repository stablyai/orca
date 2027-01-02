import { Loader2, RefreshCw, Trash2 } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { PluginMarketplaceHostSourceState } from '../../../../../preload/api/plugins/plugin-host-api'
import { managedCatalogLabel } from '../presentation/plugin-author'
import { pluginCatalogGitCopy } from '../presentation/plugin-catalog-git-copy'

export function PluginMarketplaceSourceRow({
  source,
  busy,
  refreshing,
  removing,
  onRefresh,
  onRemove
}: {
  source: PluginMarketplaceHostSourceState
  /** Any source is being added, refreshed or removed. */
  busy: boolean
  refreshing: boolean
  removing: boolean
  onRefresh: () => void
  onRemove: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex items-start gap-3 px-3.5 py-3 [&+&]:border-t [&+&]:border-border/60">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">
          {source.marketplace?.name ?? source.source.url}
          {source.managed ? (
            <Badge variant="outline" className="ml-2 align-middle">
              {managedCatalogLabel(source.managedByTeams ?? [], t)}
            </Badge>
          ) : source.official ? (
            <Badge variant="outline" className="ml-2 align-middle">
              {t('auto.components.settings.PluginMarketplaceSourceDialog.official', 'Official')}
            </Badge>
          ) : null}
        </p>
        {source.marketplace ? (
          <p className="text-xs text-muted-foreground">
            {t(
              'auto.components.settings.PluginMarketplaceSourceDialog.owner',
              'Owner: {{value0}}',
              { value0: source.marketplace.owner }
            )}
          </p>
        ) : null}
        <p className="mt-1 truncate font-mono text-xs text-muted-foreground">
          {source.source.url}#{source.source.ref}
        </p>
        {source.marketplace ? (
          <p
            className="truncate font-mono text-[11px] text-muted-foreground"
            title={source.marketplace.resolvedCommit}
          >
            {t(
              'auto.components.settings.PluginMarketplaceSourceDialog.pinnedCommit',
              'Pinned at {{value0}}',
              { value0: source.marketplace.resolvedCommit.slice(0, 10) }
            )}
          </p>
        ) : null}
        {source.stale ? (
          <p className="mt-1 text-xs text-destructive">
            {pluginCatalogGitCopy(source.error, t) ??
              t(
                'auto.components.settings.PluginMarketplaceSourceDialog.stale',
                'Couldn’t refresh. May be out of date.'
              )}
          </p>
        ) : null}
      </div>
      <Button
        variant="ghost"
        size="icon-xs"
        disabled={busy}
        aria-label={t(
          'auto.components.settings.PluginMarketplaceSourceDialog.refreshLabel',
          'Refresh {{value0}}',
          { value0: source.marketplace?.name ?? source.source.url }
        )}
        onClick={onRefresh}
      >
        <RefreshCw className={refreshing ? 'animate-spin' : undefined} />
      </Button>
      {!source.official && !source.managed ? (
        <Button
          variant="ghost"
          size="icon-xs"
          disabled={busy}
          aria-label={t(
            'auto.components.settings.PluginMarketplaceSourceDialog.removeLabel',
            'Remove {{value0}}',
            { value0: source.marketplace?.name ?? source.source.url }
          )}
          onClick={onRemove}
        >
          {removing ? (
            <Loader2 className="animate-spin" />
          ) : (
            <Trash2 className="text-destructive" />
          )}
        </Button>
      ) : null}
    </div>
  )
}
