import { useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { gitRepositoryOwnerLabel } from '../../../../../shared/plugins/catalog/plugin-marketplace'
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
import { DialogError } from '@/components/ui/dialog-parts'
import type { PluginCatalogToAdd } from '../state/use-plugin-install-link'

/** A plugin link named a catalog the user doesn't have; nothing is fetched until they add it. */
export function PluginCatalogLinkDialog({
  catalog,
  onCancel,
  onConfirm
}: {
  catalog: PluginCatalogToAdd | null
  onCancel: () => void
  onConfirm: () => Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const cancelRef = useRef<HTMLButtonElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const url = catalog?.source.url ?? ''
  const cancel = (): void => {
    setError(null)
    onCancel()
  }
  const add = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await onConfirm()
    } catch (cause) {
      console.warn('[plugins] adding a linked catalog failed:', cause)
      setError(
        t('auto.components.plugins.PluginCatalogLinkDialog.failed', 'Couldn’t add this catalog.')
      )
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog
      open={catalog !== null}
      onOpenChange={(open) => {
        if (!open && !busy) {
          cancel()
        }
      }}
    >
      <DialogContent
        surface="security"
        size="confirm"
        showCloseButton
        scrollable
        busy={busy}
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          cancelRef.current?.focus()
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {t('auto.components.plugins.PluginCatalogLinkDialog.title', 'Add catalog {{value0}}?', {
              value0: gitRepositoryOwnerLabel(url) ?? url
            })}
          </DialogTitle>
          <DialogDescription asChild>
            <div className="space-y-3">
              <p className="break-words">
                {t(
                  'auto.components.plugins.PluginCatalogLinkDialog.body',
                  'A link asked to show {{value0}} from this catalog. Add catalogs only from people you trust.',
                  { value0: catalog?.pluginKey ?? '' }
                )}
              </p>
              <p className="break-all font-mono text-xs">{url}</p>
            </div>
          </DialogDescription>
        </DialogHeader>
        {error ? <DialogError>{error}</DialogError> : null}
        <DialogFooter>
          <Button ref={cancelRef} variant="ghost" size="sm" disabled={busy} onClick={cancel}>
            {t('auto.components.plugins.PluginCatalogLinkDialog.cancel', 'Cancel')}
          </Button>
          <Button size="sm" disabled={busy} onClick={() => void add()}>
            {busy ? <Loader2 className="animate-spin" /> : null}
            {t('auto.components.plugins.PluginCatalogLinkDialog.add', 'Add catalog')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
