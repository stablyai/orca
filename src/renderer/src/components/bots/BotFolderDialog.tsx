import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import { useMemo, useRef, useState } from 'react'
import { BotFolderMembers } from './BotFolderMembers'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter
} from '@/components/ui/dialog'
import { ImeInput } from '@/lib/text-input/ime/ime-text-field'
import { cn } from '@/lib/class-names'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { useTranslate } from '@/i18n/use-translate'
import { BotFolderIconPicker } from './BotFolderIconPicker'
import { BotFolderIconPopover } from './BotFolderIconPopover'
import { BARE_HEADING_CLASS } from './create/new-bot-bare-fields'
import { FolderGlyph, folderTint, type FolderAction } from './BotFolderMenu'
import { botFolderKey, isBotFolderKey } from '../../../../shared/bots/bot-folder-tree'
import {
  createBotFolder,
  deleteBotFolder,
  folderNameKey,
  indexBotFolders,
  moveToFolder,
  unfoldFolderPath,
  type BotFolder,
  type FolderLayout
} from './bot-sidebar-folders'
import { saveFolders, unfoldBotFolder } from './bot-folder-storage'
import type { BotSidebarSelectionEntry as Entry } from './use-bot-sidebar-selection'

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
  const nameRef = useRef<HTMLInputElement>(null)
  const [name, setName] = useState(folder?.name ?? '')
  const [appearance, setAppearance] = useState<Pick<BotFolder, 'icon' | 'color'>>({
    icon: folder?.icon ?? 'Layers',
    color: folder?.color
  })
  const [loading, setLoading] = useState(false)
  const [keys, setKeys] = useState<readonly string[]>(action.kind === 'new' ? action.keys : [])
  const [savingLayout, setSavingLayout] = useState<FolderLayout | null>(null)
  const [stale, setStale] = useState(false)
  const saving = savingLayout !== null
  const visibleLayout = savingLayout ?? layout
  const adding = action.kind === 'add'
  const deleting = action.kind === 'delete'
  const creating = action.kind === 'new'
  const subfolder = creating && action.parentId !== undefined
  const fillsTile = typeof appearance.icon !== 'string' && appearance.icon.type !== 'emoji'
  const tint = typeof appearance.icon === 'string' ? folderTint(appearance.color) : undefined
  const naming = creating || action.kind === 'rename'
  const nameKey = folderNameKey(name)
  const duplicate = (value: FolderLayout) =>
    value.folders.some((f) => f.id !== folder?.id && folderNameKey(f.name) === nameKey)
  const invalid =
    naming &&
    (duplicate(visibleLayout) || nameKey === folderNameKey(t('bots.folders.none', 'No folder')))
  const eligible = useMemo(() => {
    if (!adding) {
      return []
    }
    const { byKey: parents } = indexBotFolders(visibleLayout.folders)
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
    new: subfolder
      ? t('bots.folders.newSubfolder', 'New subfolder')
      : t('bots.folders.new', 'New folder'),
    rename: t('bots.folders.rename', 'Rename folder'),
    icon: t('bots.folders.icon', 'Change icon'),
    add: t('bots.folders.add', 'Add bots or group chats'),
    delete: t('bots.folders.delete', 'Delete folder')
  }[action.kind]
  const promotes =
    deleting &&
    folder !== null &&
    (folder.keys.some(isBotFolderKey) ||
      visibleLayout.folders.some((item) => item.keys.includes(botFolderKey(folder.id))))
  const submit = async () => {
    if (saving || loading || invalid || (naming && !nameKey) || (adding && !chosen.length)) {
      return
    }
    setSavingLayout(layout)
    const unfoldsHere = isSecondaryAppWindow()
    const id = folder?.id ?? createNonSecureContextUuid()
    const revealKey = adding ? chosen[0] : subfolder ? botFolderKey(id) : undefined
    let saved = false
    try {
      saved = await saveFolders((value) => {
        if (naming && duplicate(value)) {
          return value
        }
        if (creating) {
          const next: BotFolder = { id, name: name.trim(), ...appearance, folded: false, keys: [] }
          const created = createBotFolder(value, next, action.parentId ?? null)
          const moved = chosen.length
            ? moveToFolder(created, chosen, { folder: id }, order)
            : created
          return revealKey && !unfoldsHere ? unfoldFolderPath(moved, revealKey) : moved
        }
        const current = value.folders.find((f) => f.id === id)
        if (!current || !folder || current.name !== folder.name) {
          return value
        }
        if (
          action.kind === 'icon' &&
          (current.color !== folder.color ||
            JSON.stringify(current.icon) !== JSON.stringify(folder.icon))
        ) {
          return value
        }
        if (deleting) {
          const original = new Set(folder.keys)
          if (current.keys.some((key) => !original.has(key))) {
            return value
          }
          return deleteBotFolder(value, id, order)
        }
        const updated = {
          ...value,
          folders: value.folders.map((f) =>
            f.id !== id
              ? f
              : adding
                ? { ...f, folded: unfoldsHere ? f.folded : false }
                : action.kind === 'icon'
                  ? { ...f, ...appearance }
                  : { ...f, name: name.trim() }
          )
        }
        const moved = adding ? moveToFolder(updated, chosen, { folder: id }, order) : updated
        return revealKey && !unfoldsHere ? unfoldFolderPath(moved, revealKey) : moved
      }, creating && !subfolder)
    } catch {
      setSavingLayout(null)
      return
    }
    if (saved) {
      if (unfoldsHere && revealKey) {
        unfoldBotFolder(revealKey, () => true)
      }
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
          onClose()
        }
      }}
    >
      <DialogContent size="confirm" scrollable busy={saving}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription
            className={
              adding || action.kind === 'icon' || action.kind === 'rename'
                ? 'sr-only'
                : 'break-words'
            }
          >
            {action.kind === 'icon'
              ? name
              : deleting
                ? promotes
                  ? t(
                      'bots.folders.keepNested',
                      'Delete “{{name}}”? Its folders, bots and group chats move up one level. All conversations are kept.',
                      { name }
                    )
                  : t(
                      'bots.folders.keep',
                      'Delete “{{name}}”? Bots and group chats return to the top level. All conversations are kept.',
                      { name }
                    )
                : adding
                  ? t('bots.folders.moveInto', 'Move the selected entries into “{{name}}”.', {
                      name
                    })
                  : creating && chosen.length
                    ? t('bots.folders.moveCount', 'Move selection into a new folder ({{count}}).', {
                        count: chosen.length
                      })
                    : t(
                        'bots.folders.explain',
                        'Keep related bots and group chats together in your sidebar.'
                      )}
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid min-w-0 grid-cols-1 gap-3 pt-1"
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
        >
          <div className="flex min-w-0 items-center gap-2.5 empty:hidden">
            {creating && (
              <BotFolderIconPopover
                nameRef={nameRef}
                name={name}
                appearance={appearance}
                onChange={setAppearance}
                loading={loading}
                onLoading={setLoading}
              />
            )}
            {(action.kind === 'icon' || adding) && (
              <span
                className={cn(
                  'flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-lg',
                  !fillsTile && 'bg-foreground/[0.06]'
                )}
                style={tint}
              >
                <FolderGlyph
                  folder={appearance}
                  className={fillsTile ? 'size-10' : 'size-5 text-2xl'}
                />
              </span>
            )}
            {creating && (
              <ImeInput
                ref={nameRef}
                autoFocus
                dir="auto"
                value={name}
                aria-label={t('bots.folders.name', 'Folder name')}
                placeholder={t('bots.folders.name', 'Folder name')}
                maxLength={55}
                autoComplete="off"
                spellCheck={false}
                onChange={(e) => setName(e.target.value)}
                aria-invalid={invalid}
                className={cn(BARE_HEADING_CLASS, 'ml-1.5')}
              />
            )}
            {action.kind === 'rename' && (
              <Input
                autoFocus
                className="h-10"
                focusFeedback="border"
                value={name}
                aria-label={t('bots.folders.name', 'Folder name')}
                placeholder={t('bots.folders.name', 'Folder name')}
                maxLength={55}
                onFocus={(e) => e.target.select()}
                onChange={(e) => setName(e.target.value)}
                aria-invalid={invalid}
              />
            )}
            {action.kind === 'icon' && <span className="truncate text-sm font-medium">{name}</span>}
            {adding && (
              // The description already announces the destination.
              <span aria-hidden className="flex min-w-0 flex-col">
                <span className="text-xs text-muted-foreground">
                  {t('bots.folders.destination', 'Move into')}
                </span>
                <span className="truncate text-base leading-snug font-semibold" title={name}>
                  {name}
                </span>
              </span>
            )}
          </div>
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
            <Button variant="ghost" type="button" onClick={onClose} disabled={saving}>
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
