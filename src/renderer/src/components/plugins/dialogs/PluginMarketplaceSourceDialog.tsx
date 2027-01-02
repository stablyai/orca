import { pluginCatalogGitCopy } from '../presentation/plugin-catalog-git-copy'
import { useSubmitAttempt, useFieldError } from '@/components/ui/field-error'
import { useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'
import type { PluginMarketplaceHostSourceState } from '../../../../../preload/api/plugins/plugin-host-api'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../ui/button'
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
import { PluginMarketplaceNoSources } from './PluginMarketplaceNoSources'
import { PluginMarketplaceSourceRow } from './PluginMarketplaceSourceRow'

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
      setAttempted(false)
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
            <PluginMarketplaceNoSources loading={loading} loadError={loadError} />
          ) : (
            <div className="overflow-hidden rounded-lg border border-border">
              {sources.map((source) => (
                <PluginMarketplaceSourceRow
                  key={source.id}
                  source={source}
                  busy={Boolean(busyAction)}
                  refreshing={busyAction === `refresh:${source.id}`}
                  removing={busyAction === `remove:${source.id}`}
                  onRefresh={() => void refresh(source.id)}
                  onRemove={() => void remove(source.id)}
                />
              ))}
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
