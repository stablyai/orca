import React from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { useBotFolderSave } from './use-bot-folder-save'

/** Removes only the folder; its bots and subfolders move to the parent. */
export function BotFolderRemoveDialog({
  open,
  folderName,
  parentName,
  onOpenChange,
  onConfirm
}: {
  open: boolean
  folderName: string
  parentName: string
  onOpenChange: (open: boolean) => void
  onConfirm: () => Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const { error, save, saving } = useBotFolderSave(onOpenChange)
  return (
    <Dialog open={open} onOpenChange={saving ? undefined : onOpenChange}>
      <DialogContent size="compact">
        <DialogHeader>
          <DialogTitle>{t('bots.folders.removeTitle', 'Remove folder')}</DialogTitle>
          <DialogDescription className="break-words">
            {t(
              'bots.folders.removeDescription',
              'Remove {{name}}? Its bots and subfolders move to {{parent}}.',
              { name: folderName, parent: parentName }
            )}
          </DialogDescription>
        </DialogHeader>
        {error ? (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        ) : null}
        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={saving}
            onClick={() => onOpenChange(false)}
          >
            {t('common.cancel', 'Cancel')}
          </Button>
          <Button type="button" size="sm" disabled={saving} onClick={() => void save(onConfirm)}>
            {t('bots.folders.removeConfirm', 'Remove folder')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
