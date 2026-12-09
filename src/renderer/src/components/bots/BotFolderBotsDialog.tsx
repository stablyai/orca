import React, { useMemo, useState } from 'react'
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
import type { Bot } from '../../../../shared/bot-types'
import {
  getBotSidebarFolderPathIds,
  getBotSidebarFolderPlacement,
  indexBotSidebarFolders,
  type BotSidebarFolder,
  type BotSidebarFolderPlacements,
  type BotSidebarFolders
} from '../../../../shared/bots/bot-sidebar-folders'
import { BotAvatar } from './BotAvatar'
import { botSidebarEntryKey } from './bot-sidebar-entry-keys'
import { BotPickFilter, BotPickRow, BotPickRows, FILTER_FROM, filterByName } from './BotPickList'
import { useBotFolderSave } from './use-bot-folder-save'

/** Adds several bots to a folder without changing where any other bot is placed. */
export function BotFolderBotsDialog({
  folder,
  folders,
  placements,
  bots,
  onClose,
  onConfirm
}: {
  folder: BotSidebarFolder
  folders: BotSidebarFolders
  placements: BotSidebarFolderPlacements
  bots: readonly Bot[]
  onClose: () => void
  onConfirm: (entryKeys: readonly string[]) => Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const { save, saving, error } = useBotFolderSave(onClose)
  const [selected, setSelected] = useState<string[]>([])
  const [query, setQuery] = useState('')
  const selectedSet = useMemo(() => new Set(selected), [selected])
  const foldersById = indexBotSidebarFolders(folders)
  const alreadyHere = useMemo(
    () =>
      new Set(
        bots.flatMap((bot) => {
          const key = botSidebarEntryKey(bot)
          const placement = getBotSidebarFolderPlacement(placements[key], foldersById)
          return typeof placement === 'string' &&
            getBotSidebarFolderPathIds(folders, placement).includes(folder.id)
            ? [key]
            : []
        })
      ),
    [bots, folder.id, folders, foldersById, placements]
  )
  const filtered = filterByName(bots, query, (bot) => bot.name)
  const showFilter = bots.length >= FILTER_FROM
  const noMatches = bots.length > 0 && filtered.length === 0
  const toggle = (key: string): void => {
    if (alreadyHere.has(key)) {
      return
    }
    setSelected((current) =>
      current.includes(key) ? current.filter((item) => item !== key) : [...current, key]
    )
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          onClose()
        }
      }}
    >
      <DialogContent size="compact" busy={saving}>
        <DialogHeader>
          <DialogTitle id="bot-folder-bots-title">
            {t('bots.folders.addBotsTitle', 'Move bots to {{name}}', { name: folder.name })}
          </DialogTitle>
          <DialogDescription>
            {t(
              'bots.folders.addBotsDescription',
              'Choose bots to move into this folder. Bots already in it or its subfolders stay where they are.'
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2">
          {showFilter ? <BotPickFilter value={query} onChange={setQuery} compact /> : null}
          {filtered.length > 0 ? (
            <BotPickRows role="group" labelledBy="bot-folder-bots-title" compact>
              {filtered.map((bot) => {
                const key = botSidebarEntryKey(bot)
                const here = alreadyHere.has(key)
                return (
                  <BotPickRow
                    key={key}
                    role="checkbox"
                    aria-checked={selectedSet.has(key)}
                    disabled={here || saving}
                    onClick={() => toggle(key)}
                    picture={<BotAvatar bot={bot} className="size-6 rounded-md text-xs" />}
                    name={bot.name}
                    detail={
                      here ? t('bots.folders.addBotsAlreadyHere', 'Already in this folder') : null
                    }
                    on={selectedSet.has(key)}
                    indicator="checkbox"
                  />
                )
              })}
            </BotPickRows>
          ) : (
            <p
              role="status"
              aria-atomic="true"
              className="py-4 text-center text-xs text-muted-foreground"
            >
              {noMatches
                ? t('bots.search.noMatches', 'No matches')
                : t('bots.folders.addBotsEmpty', 'No bots to show.')}
            </p>
          )}
        </div>
        {error ? (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={onClose}>
            {t('common.cancel', 'Cancel')}
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={saving || selected.length === 0}
            onClick={() => void save(() => onConfirm(selected))}
          >
            {t('bots.folders.addBotsConfirm', 'Move bots')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
