import { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import type { PluginGitUpdateReview } from '../../../../../shared/plugins/installation/plugin-git-update-review'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '../../ui/dialog'
import { pluginListEntryFromInstalled, type PluginListEntry } from '../list/plugin-list-entries'
import { PluginUpdateReview } from '../review/PluginUpdateReview'

export function PluginGitUpdateReviewDialog({
  review,
  onClose
}: {
  review: PluginGitUpdateReview
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [entry, setEntry] = useState<PluginListEntry | null | undefined>()
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<'changed' | 'failed' | null>(null)
  const decide = window.api.plugins.decideGitUpdateReview
  useEffect(() => {
    let current = true
    void window.api.plugins.list().then(
      (plugins) => {
        if (!current) {
          return
        }
        const installed = plugins.find(
          (plugin) =>
            plugin.pluginKey === review.preview.pluginKey &&
            plugin.source?.contentHash === review.installedHash
        )
        setEntry(installed ? pluginListEntryFromInstalled(installed) : null)
      },
      () => {
        if (current) {
          setEntry(null)
        }
      }
    )
    return () => {
      current = false
    }
  }, [review])

  const cancel = (): void => {
    void decide?.({ reviewId: review.reviewId, approve: false }).catch(() => undefined)
    onClose()
  }

  const approve = async (): Promise<void> => {
    if (!decide || busy || !entry) {
      return
    }
    setBusy(true)
    const outcome = await decide({ reviewId: review.reviewId, approve: true }).catch(() => null)
    setBusy(false)
    if (outcome?.status === 'updated') {
      onClose()
      return
    }
    setFailure(outcome?.status === 'changed' ? 'changed' : 'failed')
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && cancel()}>
      <DialogContent surface="security" scrollable aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>
            {t('auto.components.settings.PluginUpdateReview.title', 'Review update to {{value0}}', {
              value0: review.installedManifest.name
            })}
          </DialogTitle>
        </DialogHeader>
        {entry === undefined ? (
          <Loader2 className="mx-auto my-4 size-4 animate-spin text-muted-foreground" />
        ) : entry ? (
          <PluginUpdateReview
            entry={entry}
            preview={review.preview}
            installedManifest={review.installedManifest}
          />
        ) : null}
        {failure || entry === null ? (
          <p role="alert" className="text-xs text-destructive">
            {failure === 'failed'
              ? t(
                  'auto.components.settings.PluginUpdateAllDialog.previewError',
                  'Couldn’t read this update'
                )
              : t(
                  'plugins.gitUpdateReview.changed',
                  'The plugin or update changed. Check for updates again.'
                )}
          </p>
        ) : null}
        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={cancel}>
            {t('auto.components.settings.PluginUpdateAllDialog.cancel', 'Cancel')}
          </Button>
          <Button
            disabled={busy || !entry || !decide || failure !== null}
            onClick={(event) => event.isTrusted && void approve()}
          >
            {busy ? <Loader2 className="animate-spin" /> : null}
            {t('auto.components.settings.PluginUpdateReview.approve', 'Approve & update')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
