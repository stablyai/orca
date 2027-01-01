import { pluginCatalogGitCopy } from '../presentation/plugin-catalog-git-copy'
import { useSubmitAttempt, useFieldError } from '@/components/ui/field-error'
import { useRef, useState } from 'react'
import { Loader2, RefreshCw, Trash2 } from 'lucide-react'
import type { PluginMarketplaceHostSourceState } from '../../../../../preload/api/plugins/plugin-host-api'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../ui/button'
import { Badge } from '../../ui/badge'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../ui/dialog'
import { Input } from '../../ui/input'
import { Label } from '../../ui/label'
import { managedCatalogLabel } from '../presentation/plugin-author'

type PluginMarketplaceSourceDialogProps = {
  open: boolean
  sources: readonly PluginMarketplaceHostSourceState[]
  loading?: boolean
  loadError?: string | null
  onOpenChange: (open: boolean) => void
  onChanged: () => Promise<void>
}

function sourceError(cause: unknown, fallback: string): string {
  console.warn('[plugins] marketplace source action failed:', cause)
  return fallback
}

export function PluginMarketplaceSourceDialog({
  open,
  sources,
  loading = false,
  loadError = null,
  onOpenChange,
  onChanged
}: PluginMarketplaceSourceDialogProps): React.JSX.Element {
  const t = useTranslate()
  const [attempted, setAttempted] = useSubmitAttempt(open)
  const urlRef = useRef<HTMLInputElement>(null)
  const [url, setUrl] = useState('')
  const [gitRef, setGitRef] = useState('main')
  const refError = useFieldError(attempted && !gitRef.trim())
  const urlError = useFieldError(attempted && !url.trim())
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const [prevOpen, setPrevOpen] = useState(open)
  if (prevOpen !== open) {
    setPrevOpen(open)
    if (!open) {
      setBusyAction(null)
      setError(null)
    }
  }

  const add = async (): Promise<void> => {
    setAttempted(true)
    if (!url.trim() || !gitRef.trim() || busyAction) {
      return
    }
    setBusyAction('add')
    setError(null)
    try {
      await window.api.plugins.addMarketplace({
        kind: 'git',
        url: url.trim(),
        ref: gitRef.trim()
      })
      setUrl('')
      setGitRef('main')
      await onChanged()
    } catch (cause) {
      setError(
        sourceError(
          cause,
          t(
            'auto.components.settings.PluginMarketplaceSourceDialog.addFailed',
            'Couldn’t add this catalog. Check the URL and ref.'
          )
        )
      )
    } finally {
      setBusyAction(null)
    }
  }

  const refresh = async (sourceId: string): Promise<void> => {
    setBusyAction(`refresh:${sourceId}`)
    setError(null)
    try {
      await window.api.plugins.refreshMarketplaces({ sourceId })
      await onChanged()
    } catch (cause) {
      setError(
        pluginCatalogGitCopy(cause, t) ??
          sourceError(
            cause,
            t(
              'auto.components.settings.PluginMarketplaceSourceDialog.refreshFailed',
              "Couldn't refresh this catalog. Try again."
            )
          )
      )
    } finally {
      setBusyAction(null)
    }
  }

  const remove = async (sourceId: string): Promise<void> => {
    setBusyAction(`remove:${sourceId}`)
    setError(null)
    try {
      await window.api.plugins.removeMarketplace({ sourceId })
      await onChanged()
    } catch (cause) {
      setError(
        sourceError(
          cause,
          t(
            'auto.components.settings.PluginMarketplaceSourceDialog.removeFailed',
            'Could not remove this catalog.'
          )
        )
      )
    } finally {
      setBusyAction(null)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => !busyAction && onOpenChange(nextOpen)}>
      <DialogContent
        surface="security"
        scrollable
        busy={busyAction !== null}
        className="sm:max-w-xl"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          urlRef.current?.focus()
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {t('auto.components.settings.PluginMarketplaceSourceDialog.title', 'Catalog sources')}
          </DialogTitle>
          <DialogDescription>
            {t(
              'auto.components.settings.PluginMarketplaceSourceDialog.description',
              'Git repositories that list plugins'
            )}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3 rounded-lg border border-border p-4"
          onSubmit={(event) => {
            event.preventDefault()
            void add()
          }}
        >
          <div className="space-y-1">
            <Label htmlFor="plugin-marketplace-url">
              {t('auto.components.settings.PluginMarketplaceSourceDialog.urlLabel', 'Git URL')}
            </Label>
            <p className="text-xs text-muted-foreground">
              {t(
                'auto.components.settings.PluginMarketplaceSourceDialog.urlDescription',
                'HTTPS or SSH, with an orca-catalog.json'
              )}
            </p>
          </div>
          <Input
            ref={urlRef}
            id="plugin-marketplace-url"
            {...urlError.props}
            value={url}
            disabled={Boolean(busyAction)}
            placeholder={t(
              'auto.components.settings.PluginMarketplaceSourceDialog.urlPlaceholder',
              'https://git.example.com/team/plugins.git'
            )}
            onChange={(event) => setUrl(event.target.value)}
          />
          {urlError.hint}
          <div className="space-y-1">
            <Label htmlFor="plugin-marketplace-ref">
              {t('auto.components.settings.PluginMarketplaceSourceDialog.refLabel', 'Git ref')}
            </Label>
            <p className="text-xs text-muted-foreground">
              {t(
                'auto.components.settings.PluginMarketplaceSourceDialog.refDescription',
                'Branch, tag, or commit'
              )}
            </p>
          </div>
          <div className="flex gap-2">
            <Input
              id="plugin-marketplace-ref"
              {...refError.props}
              value={gitRef}
              disabled={Boolean(busyAction)}
              onChange={(event) => setGitRef(event.target.value)}
            />
            <Button type="submit" className="min-w-28" disabled={Boolean(busyAction)}>
              {busyAction === 'add' ? <Loader2 className="animate-spin" /> : null}
              {busyAction === 'add'
                ? t('auto.components.settings.PluginMarketplaceSourceDialog.adding', 'Adding…')
                : t('auto.components.settings.PluginMarketplaceSourceDialog.add', 'Add source')}
            </Button>
          </div>
          {refError.hint}
        </form>
        <div className="space-y-2">
          <p className="text-[11px] font-semibold uppercase tracking-[0.05em] text-muted-foreground">
            {t('auto.components.settings.PluginMarketplaceSourceDialog.configured', 'Sources')}
          </p>
          {sources.length === 0 ? (
            loading ? (
              <p
                role="status"
                className="flex items-center justify-center gap-2 rounded-lg border border-dashed border-border px-4 py-5 text-center text-sm text-muted-foreground"
              >
                <Loader2 className="size-3 animate-spin" />
                {t('common.loading', 'Loading…')}
              </p>
            ) : loadError ? (
              <p
                role="alert"
                className="rounded-lg border border-dashed border-border px-4 py-5 text-center text-sm text-destructive"
              >
                {loadError}
              </p>
            ) : (
              <p className="rounded-lg border border-dashed border-border px-4 py-5 text-center text-sm text-muted-foreground">
                {t(
                  'auto.components.settings.PluginMarketplaceSourceDialog.empty',
                  'No sources yet'
                )}
              </p>
            )
          ) : (
            <div className="overflow-hidden rounded-lg border border-border">
              {sources.map((source) => {
                const refreshing = busyAction === `refresh:${source.id}`
                const removing = busyAction === `remove:${source.id}`
                return (
                  <div
                    key={source.id}
                    className="flex items-start gap-3 px-3.5 py-3 [&+&]:border-t [&+&]:border-border/60"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium">
                        {source.marketplace?.name ?? source.source.url}
                        {source.managed ? (
                          <Badge variant="outline" className="ml-2 align-middle">
                            {managedCatalogLabel(source.managedByTeams ?? [], t)}
                          </Badge>
                        ) : source.official ? (
                          <Badge variant="outline" className="ml-2 align-middle">
                            {t(
                              'auto.components.settings.PluginMarketplaceSourceDialog.official',
                              'Official'
                            )}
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
                      disabled={Boolean(busyAction)}
                      aria-label={t(
                        'auto.components.settings.PluginMarketplaceSourceDialog.refreshLabel',
                        'Refresh {{value0}}',
                        { value0: source.marketplace?.name ?? source.source.url }
                      )}
                      onClick={() => void refresh(source.id)}
                    >
                      <RefreshCw className={refreshing ? 'animate-spin' : undefined} />
                    </Button>
                    {!source.official && !source.managed ? (
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        disabled={Boolean(busyAction)}
                        aria-label={t(
                          'auto.components.settings.PluginMarketplaceSourceDialog.removeLabel',
                          'Remove {{value0}}',
                          { value0: source.marketplace?.name ?? source.source.url }
                        )}
                        onClick={() => void remove(source.id)}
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
              })}
            </div>
          )}
        </div>
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
        <DialogFooter>
          <Button
            variant="ghost"
            disabled={Boolean(busyAction)}
            onClick={() => onOpenChange(false)}
          >
            {t('auto.components.settings.PluginMarketplaceSourceDialog.done', 'Done')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
