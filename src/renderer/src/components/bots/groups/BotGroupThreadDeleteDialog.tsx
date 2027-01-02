import { useState, type RefObject } from 'react'
import { Loader2 } from 'lucide-react'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel, DialogError } from '@/components/ui/dialog-parts'
import { useTranslate } from '@/i18n/use-translate'
import { deleteBotGroupThread } from '@/lib/bot-group-catalog'
import { botGroupRoomLabel } from '@/lib/bot-group-room-label'
import { botGroupDeleteThreadErrorMessage } from '../core/bot-presentation'

/** Confirms and permanently deletes one thread of a bot group. */
export function BotGroupThreadDeleteDialog({
  group,
  threadId,
  onClose,
  returnFocusRef
}: {
  group: BotGroup
  threadId: string
  onClose: () => void
  /** Stable control to focus when this triggerless dialog closes, if still mounted. */
  returnFocusRef?: RefObject<HTMLElement | null>
}): React.JSX.Element {
  const t = useTranslate()
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const title = botGroupRoomLabel(group, threadId)

  const confirmDelete = async (): Promise<void> => {
    if (deleting) {
      return
    }
    setDeleting(true)
    setError(null)
    try {
      await deleteBotGroupThread(group, threadId)
      onClose()
    } catch (err) {
      setError(botGroupDeleteThreadErrorMessage(err))
      setDeleting(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !deleting && onClose()}>
      <DialogContent
        size="confirm"
        busy={deleting}
        initialFocus="cancel"
        onCloseAutoFocus={(event) => {
          const target = returnFocusRef?.current
          if (target?.isConnected) {
            event.preventDefault()
            target.focus({ preventScroll: true })
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {t('bots.groups.deleteThreadTitle', 'Delete {{name}}?', { name: title })}
          </DialogTitle>
          <DialogDescription>
            {t(
              'bots.groups.deleteThreadDescription',
              'This permanently removes this thread’s messages and closes its bot chats. The group and its other threads stay intact.'
            )}
          </DialogDescription>
        </DialogHeader>
        {error ? <DialogError>{error}</DialogError> : null}
        <DialogFooter>
          <DialogCancel>{t('bots.groups.cancel', 'Cancel')}</DialogCancel>
          <Button
            type="button"
            size="sm"
            variant="destructive"
            disabled={deleting}
            onClick={() => void confirmDelete()}
          >
            {deleting ? (
              <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" />
            ) : null}
            {deleting
              ? t('bots.groups.deletingThread', 'Deleting…')
              : t('bots.groups.deleteThreadConfirm', 'Delete thread')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
