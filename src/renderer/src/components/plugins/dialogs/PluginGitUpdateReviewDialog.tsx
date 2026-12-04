import { useEffect, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import type { PluginGitUpdateReview } from '../../../../../shared/plugins/installation/plugin-git-update-review'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '../../ui/dialog'
import { pluginListEntryFromInstalled, type PluginListEntry } from '../list/plugin-list-entries'
import { PluginUpdateReview } from '../review/PluginUpdateReview'

// Why: a plugin's own press opens this review, so a press it lured (a double click, a held key)
// must not land on Approve as the review appears.
const APPROVE_ARM_DELAY_MS = 700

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
  const [failure, setFailure] = useState<'changed' | 'failed' | 'busy' | 'cancel-failed' | null>(
    null
  )
  const [armed, setArmed] = useState(false)
  const pressStarted = useRef(false)
  const approvalBlocked = failure === 'changed' || failure === 'failed'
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

  useEffect(() => {
    if (!entry) {
      return
    }
    const timer = setTimeout(() => setArmed(true), APPROVE_ARM_DELAY_MS)
    return () => clearTimeout(timer)
  }, [entry])

  const startPress = (event: React.PointerEvent | React.KeyboardEvent): void => {
    pressStarted.current = armed && event.isTrusted && !('repeat' in event && event.repeat)
  }

  const submit = async (approve: boolean): Promise<void> => {
    if (!decide || busy || (approve && (!entry || approvalBlocked))) {
      return
    }
    setBusy(true)
    const outcome = await decide({ reviewId: review.reviewId, approve }).catch(() => null)
    setBusy(false)
    if (outcome?.status === 'updated') {
      if (outcome.needsReview) {
        toast.info(
          t(
            'plugins.gitUpdateReview.installedNeedsReview',
            'Update installed. Review the plugin in Settings → Plugins.'
          )
        )
      }
      onClose()
      return
    }
    if (outcome?.status === 'cancelled' || (!approve && outcome?.status === 'changed')) {
      onClose()
      return
    }
    if (outcome?.status === 'busy') {
      setFailure('busy')
    } else if (!approve) {
      setFailure('cancel-failed')
    } else {
      setFailure(outcome?.status === 'changed' ? 'changed' : 'failed')
    }
  }

  let errorMessage: string | null = null
  if (failure === 'busy') {
    errorMessage = t('plugins.gitUpdateReview.busy', 'The plugin is busy. Try again.')
  } else if (failure === 'cancel-failed') {
    errorMessage = t(
      'plugins.gitUpdateReview.cancelFailed',
      'Couldn’t cancel the review. Try again.'
    )
  } else if (failure === 'failed') {
    errorMessage = t(
      'auto.components.settings.PluginUpdateAllDialog.previewError',
      'Couldn’t read this update'
    )
  } else if (failure === 'changed' || entry === null) {
    errorMessage = t(
      'plugins.gitUpdateReview.changed',
      'The plugin or update changed. Check for updates again.'
    )
  }

  return (
    <Dialog open onOpenChange={(open) => !open && void submit(false)}>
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
        {errorMessage ? (
          <p role="alert" className="text-xs text-destructive">
            {errorMessage}
          </p>
        ) : null}
        <DialogFooter>
          <Button variant="ghost" disabled={busy || !decide} onClick={() => void submit(false)}>
            {t('auto.components.settings.PluginUpdateAllDialog.cancel', 'Cancel')}
          </Button>
          <Button
            disabled={busy || !entry || !decide || approvalBlocked || !armed}
            onPointerDown={startPress}
            onKeyDown={startPress}
            onClick={(event) => {
              const pressed = pressStarted.current
              pressStarted.current = false
              if (event.isTrusted && pressed) {
                void submit(true)
              }
            }}
          >
            {busy ? <Loader2 className="animate-spin" /> : null}
            {t('auto.components.settings.PluginUpdateReview.approve', 'Approve & update')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
