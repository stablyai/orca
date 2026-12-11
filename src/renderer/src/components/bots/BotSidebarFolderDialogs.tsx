import React, { useId, useRef, useState } from 'react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { useBots } from '@/lib/bot-catalog'
import { botSidebarEntryKey } from './bot-sidebar-entry-keys'
import { BotFolderDeleteDialog } from './BotSidebarFolderDeleteDialog'
import {
  BOT_SIDEBAR_FOLDER_NAME_MAX,
  botSidebarFolderNameProblem
} from '../../../../shared/bots/bot-sidebar-folders'
import {
  botSidebarFolderActions,
  openBotSidebarFolderDialog,
  readBotSidebarFolders,
  useBotSidebarFolderDialog,
  useBotSidebarFolders
} from './bot-sidebar-folder-store'

/** The folder dialogs any menu can ask for: name a new or renamed folder, or confirm a delete. */
export function BotSidebarFolderDialogs(): React.JSX.Element | null {
  const request = useBotSidebarFolderDialog()
  const { folders, placements } = useBotSidebarFolders()
  const bots = useBots()
  const close = (): void => openBotSidebarFolderDialog(null)
  if (!request) {
    return null
  }
  if (request.kind === 'create') {
    return (
      <BotFolderNameDialog
        key="create"
        initialName=""
        onClose={close}
        onSubmit={(name) => botSidebarFolderActions.create(name, request.botKey)}
      />
    )
  }
  const folder = folders.find(({ id }) => id === request.folderId)
  if (!folder) {
    return null
  }
  if (request.kind === 'rename') {
    return (
      <BotFolderNameDialog
        key={`rename:${folder.id}`}
        folderId={folder.id}
        initialName={folder.name}
        onClose={close}
        onSubmit={(name) => botSidebarFolderActions.rename(folder.id, name)}
      />
    )
  }
  // Bots only: a placement left by a deleted bot moves nothing.
  const count = bots.filter((bot) => placements[botSidebarEntryKey(bot)] === folder.id).length
  return (
    <BotFolderDeleteDialog
      name={folder.name}
      count={count}
      onClose={close}
      onConfirm={() => botSidebarFolderActions.delete(folder.id)}
    />
  )
}

function BotFolderNameDialog({
  folderId,
  initialName,
  onClose,
  onSubmit
}: {
  /** Set when renaming, so the folder's own name isn't a duplicate. */
  folderId?: string
  initialName: string
  onClose: () => void
  onSubmit: (name: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const inputId = useId()
  const errorId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const [name, setName] = useState(initialName)
  // Shown after a submit, so typing the first letter doesn't greet the owner with an error.
  const [tried, setTried] = useState(false)
  const problem = botSidebarFolderNameProblem(readBotSidebarFolders(), name, folderId)
  const error =
    problem === 'empty'
      ? t('bots.folders.nameEmpty', 'Enter a folder name.')
      : problem === 'duplicate'
        ? t('bots.folders.nameDuplicate', 'A folder named “{{name}}” already exists.', {
            name: name.trim()
          })
        : null
  const showError = tried || problem === 'duplicate' ? error : null
  const submit = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    setTried(true)
    if (problem) {
      inputRef.current?.focus()
      return
    }
    onSubmit(name.trim())
    onClose()
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        size="compact"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          inputRef.current?.focus()
          inputRef.current?.select()
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {folderId
              ? t('bots.folders.renameTitle', 'Rename folder')
              : t('bots.folders.newTitle', 'New folder')}
          </DialogTitle>
          <DialogDescription>
            {t(
              'bots.folders.nameDescription',
              'Folders organize your Bots sidebar on this computer. They are not group chats.'
            )}
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={submit} noValidate>
          <div className="space-y-1">
            <Label htmlFor={inputId} variant="dialog-field">
              {t('bots.folders.nameLabel', 'Folder name')}
            </Label>
            <Input
              id={inputId}
              ref={inputRef}
              value={name}
              maxLength={BOT_SIDEBAR_FOLDER_NAME_MAX}
              placeholder={t('bots.folders.namePlaceholder', 'e.g. Clients')}
              aria-invalid={showError ? true : undefined}
              aria-describedby={showError ? errorId : undefined}
              onChange={(event) => setName(event.target.value)}
            />
            {showError ? (
              <p id={errorId} role="alert" className="text-xs text-destructive">
                {showError}
              </p>
            ) : null}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" size="sm" onClick={onClose}>
              {t('common.cancel', 'Cancel')}
            </Button>
            <Button type="submit" size="sm" disabled={problem === 'duplicate'}>
              {folderId
                ? t('bots.folders.save', 'Save')
                : t('bots.folders.create', 'Create folder')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
