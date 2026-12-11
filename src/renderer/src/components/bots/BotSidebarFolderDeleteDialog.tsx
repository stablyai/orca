import React, { useRef } from 'react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

// Why its own file: protected-copy scans a whole file, so keeping the destructive confirm apart
// leaves the folder name dialog's copy open to language packs.
/** Confirms deleting a folder; its bots move out, none is deleted. */
export function BotFolderDeleteDialog({
  name,
  count,
  onClose,
  onConfirm
}: {
  name: string
  count: number
  onClose: () => void
  onConfirm: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const confirmRef = useRef<HTMLButtonElement>(null)
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        size="compact"
        showCloseButton={false}
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          confirmRef.current?.focus()
        }}
      >
        <DialogHeader>
          <DialogTitle size="compact">
            {t('bots.folders.deleteTitle', 'Delete “{{name}}”?', { name })}
          </DialogTitle>
          <DialogDescription>
            {count > 0
              ? t(
                  'bots.folders.deleteDescription',
                  'Its {{count}} bots move out of the folder. No bot is deleted.',
                  { count, defaultValue_one: 'Its bot moves out of the folder. No bot is deleted.' }
                )
              : t('bots.folders.deleteEmptyDescription', 'The folder is empty.')}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="outline" size="sm" onClick={onClose}>
            {t('common.cancel', 'Cancel')}
          </Button>
          <Button
            ref={confirmRef}
            type="button"
            variant="destructive"
            size="sm"
            onClick={() => {
              onConfirm()
              onClose()
            }}
          >
            {t('bots.folders.deleteConfirm', 'Delete folder')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
