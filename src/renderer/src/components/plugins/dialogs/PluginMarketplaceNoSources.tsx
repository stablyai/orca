import { Loader2 } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'

/** Stands in for the source list: still loading, couldn't load, or nothing added yet. */
export function PluginMarketplaceNoSources({
  loading,
  loadError
}: {
  loading: boolean
  loadError: string | null
}): React.JSX.Element {
  const t = useTranslate()
  if (loading) {
    return (
      <p
        role="status"
        className="flex items-center justify-center gap-2 rounded-lg border border-dashed border-border px-4 py-5 text-center text-sm text-muted-foreground"
      >
        <Loader2 className="size-3 animate-spin" />
        {t('common.loading', 'Loading…')}
      </p>
    )
  }
  if (loadError) {
    return (
      <p
        role="alert"
        className="rounded-lg border border-dashed border-border px-4 py-5 text-center text-sm text-destructive"
      >
        {loadError}
      </p>
    )
  }
  return (
    <p className="rounded-lg border border-dashed border-border px-4 py-5 text-center text-sm text-muted-foreground">
      {t('auto.components.settings.PluginMarketplaceSourceDialog.empty', 'No sources yet')}
    </p>
  )
}
