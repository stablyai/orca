import { useRef } from 'react'
import { Loader2 } from 'lucide-react'
import type { PluginHostListEntry } from '../../../../../shared/plugins/plugin-list-entry'
import { joinSentences } from '../../../../../shared/text/sentence-joining'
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

type PluginRemoveDialogProps = {
  plugin: PluginHostListEntry | null
  busy: boolean
  onCancel: () => void
  onConfirm: (plugin: PluginHostListEntry) => void
}

export function PluginRemoveDialog({
  plugin,
  busy,
  onCancel,
  onConfirm
}: PluginRemoveDialogProps): React.JSX.Element {
  const t = useTranslate()
  const cancelRef = useRef<HTMLButtonElement>(null)
  const description = plugin?.isDev
    ? t(
        'auto.components.settings.PluginRemoveDialog.devDescription',
        'It’s a development plugin: Orca stops loading it from its folder. The folder stays on disk; add it again under Development folders.'
      )
    : joinSentences([
        t('auto.components.settings.PluginRemoveDialog.description', 'Its data is removed too.'),
        t(
          'auto.components.settings.PluginRemoveDialog.pausesAutomations',
          'Automations it created are paused, and stay paused if you install it again.'
        )
      ])
  return (
    <Dialog open={Boolean(plugin)} onOpenChange={(open) => !open && !busy && onCancel()}>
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
            {t('auto.components.settings.PluginRemoveDialog.title', 'Remove {{value0}}?', {
              value0: plugin?.name ?? ''
            })}
          </DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button ref={cancelRef} variant="ghost" size="sm" disabled={busy} onClick={onCancel}>
            {t('auto.components.settings.PluginRemoveDialog.cancel', 'Cancel')}
          </Button>
          <Button
            variant="destructive"
            size="sm"
            disabled={busy || !plugin}
            onClick={() => plugin && onConfirm(plugin)}
          >
            {busy ? <Loader2 className="animate-spin" /> : null}
            {t('auto.components.settings.PluginRemoveDialog.remove', 'Remove')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
