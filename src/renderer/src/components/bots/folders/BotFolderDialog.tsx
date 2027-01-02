import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { useMemo, useState } from 'react'
import { BotFolderMembers } from './BotFolderMembers'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter
} from '@/components/ui/dialog'
import { useCancelledDialogFocus } from '@/components/dismiss/use-cancelled-dialog-focus'
import { typingFocusTarget } from '@/components/languages/focus-return'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { useTranslate } from '@/i18n/use-translate'
import { BotFolderIconPicker } from './BotFolderIconPicker'
import { BotFolderDialogDescription } from './BotFolderDialogDescription'
import { BotFolderIdentityRow } from './BotFolderIdentityRow'
import type { FolderAction } from './BotFolderMenu'
import {
  applyBotFolderAction,
  isFolderNameTaken,
  type BotFolderAppearance
} from './bot-folder-action'
import { folderNameKey, type FolderLayout } from './bot-sidebar-folders'
import { saveFolders, toggleBotFolder } from './bot-folder-storage'
import type { BotSidebarSelectionEntry as Entry } from '../sidebar/ordering/use-bot-sidebar-selection'

export function BotFolderDialog({
  action,
  layout,
  entries,
  order,
  onClose,
  onSaved
}: {
  action: FolderAction
  layout: FolderLayout
  entries: readonly Entry[]
  /** Every entry's id, also of those in other windows. */
  order: readonly string[]
  onClose: () => void
  onSaved: (folderId: string | null) => void
}) {
  const t = useTranslate()
  const folder = action.kind === 'new' ? null : action.folder
  const [name, setName] = useState(folder?.name ?? '')
  const [appearance, setAppearance] = useState<BotFolderAppearance>({
    icon: folder?.icon ?? 'Layers',
    color: folder?.color
  })
  const [loading, setLoading] = useState(false)
  const [keys, setKeys] = useState<readonly string[]>(action.kind === 'new' ? action.keys : [])
  const [savingLayout, setSavingLayout] = useState<FolderLayout | null>(null)
  const [stale, setStale] = useState(false)
  const { markCancelled, focusProps } = useCancelledDialogFocus(typingFocusTarget)
  const cancel = (): void => {
    markCancelled()
    onClose()
  }
  const saving = savingLayout !== null
  const visibleLayout = savingLayout ?? layout
  const adding = action.kind === 'add'
  const deleting = action.kind === 'delete'
  const creating = action.kind === 'new'
  const naming = creating || action.kind === 'rename'
  const nameKey = folderNameKey(name)
  const invalid =
    naming &&
    (isFolderNameTaken(visibleLayout, name, folder?.id) ||
      nameKey === folderNameKey(t('bots.folders.none', 'No folder')))
  const eligible = useMemo(() => {
    if (!adding) {
      return []
    }
    const parents = new Map(
      visibleLayout.folders.flatMap((f) => f.keys.map((key) => [key, f] as const))
    )
    return entries.flatMap((entry) => {
      const parent = parents.get(entry.id)
      return parent?.id === folder?.id ? [] : [{ entry, parent }]
    })
  }, [adding, visibleLayout.folders, entries, folder?.id])
  const selected = useMemo(() => new Set(keys), [keys])
  const chosen = adding
    ? eligible.filter(({ entry }) => selected.has(entry.id)).map(({ entry }) => entry.id)
    : keys
  const title = {
    new: t('bots.folders.new', 'New folder'),
    rename: t('bots.folders.rename', 'Rename folder'),
    icon: t('bots.folders.icon', 'Change icon'),
    add: name
      ? t('bots.folders.addTo', 'Add to {{name}}', { name })
      : t('bots.folders.add', 'Add bots or group chats'),
    delete: t('bots.folders.delete', 'Delete folder')
  }[action.kind]
  const submit = async () => {
    if (saving || loading || invalid || (naming && !nameKey) || (adding && !chosen.length)) {
      return
    }
    setSavingLayout(layout)
    const unfoldsHere = isSecondaryAppWindow()
    const id = folder?.id ?? createNonSecureContextUuid()
    let saved = false
    try {
      saved = await saveFolders(
        (value) =>
          applyBotFolderAction(value, { action, id, name, appearance, chosen, order, unfoldsHere }),
        { recoverOnCreate: creating }
      )
    } catch {
      setSavingLayout(null)
      return
    }
    if (saved) {
      if (unfoldsHere && adding && folder?.folded) {
        toggleBotFolder(folder)
      }
      // After a save, too, nothing else takes the keyboard.
      markCancelled()
      onSaved(deleting ? null : id)
    } else {
      setSavingLayout(null)
      setStale(true)
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) {
          cancel()
        }
      }}
    >
      <DialogContent
        size="confirm"
        scrollable
        busy={saving}
        onInteractOutside={preventOutsideDismissWhenDirty(
          () =>
            (adding && chosen.length > 0) ||
            name !== (folder?.name ?? '') ||
            appearance.icon !== (folder?.icon ?? 'Layers') ||
            appearance.color !== folder?.color
        )}
        onCloseAutoFocus={focusProps.onCloseAutoFocus}
        onOpenAutoFocus={(event) => {
          focusProps.onOpenAutoFocus()
          // The closing menu takes the name's autofocus back; the first control here is the icon button.
          const nameField =
            creating && event.target instanceof HTMLElement
              ? event.target.querySelector('input')
              : null
          if (nameField) {
            event.preventDefault()
            nameField.focus()
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <BotFolderDialogDescription kind={action.kind} name={name} moving={chosen.length} />
        </DialogHeader>
        <form
          className="grid min-w-0 grid-cols-1 gap-3 pt-1"
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
        >
          <BotFolderIdentityRow
            kind={action.kind}
            name={name}
            onNameChange={setName}
            invalid={invalid}
            appearance={appearance}
            onAppearanceChange={setAppearance}
            loading={loading}
            onLoading={setLoading}
          />
          {invalid && (
            <p role="alert" className="text-xs text-destructive">
              {t('bots.folders.conflict', 'This name is already in use.')}
            </p>
          )}
          {stale && (
            <p role="alert" className="text-xs text-destructive">
              {t(
                'bots.folders.stale',
                'Could not apply the change. Reopen the folder and try again.'
              )}
            </p>
          )}
          {action.kind === 'icon' && (
            <BotFolderIconPicker
              name={name}
              appearance={appearance}
              onChange={setAppearance}
              loading={loading}
              onLoading={setLoading}
            />
          )}
          {adding && (
            <BotFolderMembers
              eligible={eligible}
              selected={selected}
              toggle={(id) =>
                setKeys((prev) =>
                  prev.includes(id) ? prev.filter((k) => k !== id) : [...prev, id]
                )
              }
            />
          )}
          <DialogFooter>
            <Button variant="ghost" type="button" onClick={cancel} disabled={saving}>
              {t('common.cancel', 'Cancel')}
            </Button>
            <Button
              type="submit"
              variant={deleting ? 'destructive' : 'default'}
              disabled={
                saving || loading || invalid || (naming && !nameKey) || (adding && !chosen.length)
              }
            >
              {deleting
                ? title
                : adding
                  ? chosen.length
                    ? t('bots.folders.moveSelected', 'Move ({{count}})', { count: chosen.length })
                    : t('bots.folders.moveEmpty', 'Move')
                  : creating
                    ? t('bots.folders.create', 'Create folder')
                    : t('common.save', 'Save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
