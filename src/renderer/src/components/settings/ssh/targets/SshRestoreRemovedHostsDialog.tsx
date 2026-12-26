import { useEffect, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../../ui/dialog'
import { DialogDisclosure } from '@/components/ui/dialog-parts'

type RemovedAliases =
  | { status: 'loading' }
  | { status: 'ready'; aliases: string[]; complete: boolean }
  | { status: 'unavailable' }

export function SshRestoreRemovedHostsDialog({
  open,
  busy,
  onOpenChange,
  onConfirm
}: {
  open: boolean
  busy: boolean
  onOpenChange: (open: boolean) => void
  onConfirm: () => void | Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const cancelRef = useRef<HTMLButtonElement>(null)
  const [removed, setRemoved] = useState<RemovedAliases>({ status: 'loading' })

  useEffect(() => {
    if (!open) {
      return
    }
    let cancelled = false
    // External restore closes this dialog; reset so reopening cannot show the old list.
    setRemoved({ status: 'loading' })
    window.api.ssh
      .listConfigHosts({ refresh: true })
      .then((result) => {
        if (!cancelled) {
          const aliases = result.hosts.filter((host) => host.previouslyRemoved)
          setRemoved({
            status: 'ready',
            aliases: aliases.map((host) => host.alias),
            // The host list is capped; a cut-off list has no exact count.
            complete: result.hosts.length === result.matchCount
          })
        }
      })
      // The list informs confirmation; unreadability must not block restore.
      .catch(() => !cancelled && setRemoved({ status: 'unavailable' }))
    return () => {
      cancelled = true
    }
  }, [open])

  const aliases = removed.status === 'ready' ? removed.aliases : []
  // A cut-off list with no removed host shown may still hide some, so it is not empty.
  const nothingToRestore = removed.status === 'ready' && removed.complete && aliases.length === 0
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (busy) {
          return
        }
        if (!next) {
          setRemoved({ status: 'loading' })
        }
        onOpenChange(next)
      }}
    >
      <DialogContent
        size="confirm"
        scrollable
        // The host toggle comes before Cancel, so name the starting focus.
        onOpenAutoFocus={(event) => {
          if (cancelRef.current?.disabled === false) {
            event.preventDefault()
            cancelRef.current.focus()
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {removed.status === 'ready' && removed.complete && aliases.length > 0
              ? t(
                  'auto.components.settings.SshRestoreRemovedHosts.titleCount',
                  'Restore {{count}} removed hosts?',
                  {
                    count: aliases.length,
                    defaultValue_one: 'Restore {{count}} removed host?'
                  }
                )
              : t(
                  'auto.components.settings.SshRestoreRemovedHosts.title',
                  'Restore removed hosts?'
                )}
          </DialogTitle>
          <DialogDescription>
            {t(
              'auto.components.settings.SshRestoreRemovedHosts.description',
              'Restore removed ~/.ssh/config hosts in Settings and all host pickers.'
            )}
          </DialogDescription>
        </DialogHeader>
        <div role="status" className="text-[13px] text-muted-foreground empty:hidden">
          {removed.status === 'loading' ? (
            <>
              <Loader2 aria-hidden="true" className="size-3 animate-spin" />
              <span className="sr-only">{t('common.loading', 'Loading…')}</span>
            </>
          ) : nothingToRestore ? (
            t(
              'auto.components.settings.SshRestoreRemovedHosts.none',
              'No removed hosts from ~/.ssh/config.'
            )
          ) : null}
        </div>
        {aliases.length > 0 ? (
          <DialogDisclosure
            variant="code"
            label={t('auto.components.settings.SshRestoreRemovedHosts.showHosts', 'Show hosts')}
          >
            <ul>
              {aliases.map((alias) => (
                <li key={alias} className="break-all">
                  {alias}
                </li>
              ))}
            </ul>
          </DialogDisclosure>
        ) : null}
        <DialogFooter>
          <Button
            ref={cancelRef}
            variant="ghost"
            size="sm"
            onClick={() => {
              setRemoved({ status: 'loading' })
              onOpenChange(false)
            }}
            disabled={busy}
          >
            {t('auto.components.settings.SshDestructiveActionDialog.895b216267', 'Cancel')}
          </Button>
          <Button
            size="sm"
            onClick={() => void onConfirm()}
            disabled={busy || removed.status === 'loading' || nothingToRestore}
          >
            {busy ? <Loader2 className="size-3 animate-spin" /> : null}
            {t('auto.components.settings.SshRestoreRemovedHosts.confirm', 'Restore')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
