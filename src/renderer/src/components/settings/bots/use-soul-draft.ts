import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { useSaveBeforeWindowClose } from '@/app-shell/shutdown/use-save-before-window-close'
import { useSaveOnClose } from '@/app-shell/shutdown/use-save-on-close'
import { useBotSettingsLeaveGuard } from '@/components/bots/settings-view/bot-settings-leave-guard'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import type { BotHome } from './bot-home-files'
import {
  claimSoulEdit,
  dropSoulEdit,
  isSoulConflict,
  leaveSoulEdit,
  rebaseSoulEdit,
  saveSoulEdit,
  soulEditAt,
  soulEditPlace,
  subscribeToSoulEdits,
  typeSoul
} from './soul-edits'
import { type BotHomeFile, type BotHomeFileWrite, useStableBotHome } from './use-bot-home-file'

export const SOUL_FILE = 'SOUL.md'

type SoulDraft = {
  draft: string
  setDraft: (draft: string) => void
  state: 'saving' | 'unsaved' | 'saved'
  /** Someone else wrote the file under an edit; nothing saves until the owner picks one text. */
  changedOnDisk: boolean
  saveDraft: () => void
  keepMine: () => void
  takeTheirs: () => void
}

/** Shows the signed-in account's edit of SOUL.md, or the disk text without one. */
export function useSoulDraft(file: BotHomeFile & { disk: string }, listedHome: BotHome): SoulDraft {
  const t = useTranslate()
  const home = useStableBotHome(listedHome)
  const account = useAppStoreKey('orcaProfileAuthStatus', (status) => status?.cloud?.userId ?? null)
  const place = useMemo(() => soulEditPlace(home, account), [home, account])
  const edit = useSyncExternalStore(
    useCallback((changed) => subscribeToSoulEdits(place.own, changed), [place]),
    () => soulEditAt(place)
  )
  const { disk, refresh, write } = file
  const draft = edit?.draft ?? disk
  const changedOnDisk = edit !== undefined && isSoulConflict(edit, disk)
  const saving = edit?.saving ?? null

  useEffect(() => {
    claimSoulEdit(place)
    // The disk moved to a text of the owner's.
    if (edit && !edit.saving && disk !== edit.base && !isSoulConflict(edit, disk)) {
      rebaseSoulEdit(place, disk)
    }
  }, [place, edit, disk])
  // A save can be the closed editor's, whose own re-read this one doesn't see.
  useEffect(() => {
    void saving?.then((outcome) => (outcome === 'changed-on-disk' ? refresh() : undefined))
  }, [saving, refresh])

  useSaveOnClose(() => void leaveSoulEdit(place, disk, write), place)
  // A conflict stops the first close, so its notice can be answered; the next close goes through.
  const conflictStoppedClose = useRef(false)
  useEffect(() => {
    if (!changedOnDisk) {
      conflictStoppedClose.current = false
    }
  }, [changedOnDisk])
  useSaveBeforeWindowClose(draft, async (automatic) => {
    if (!changedOnDisk || saving) {
      const outcome = await (changedOnDisk ? saving : saveSoulEdit(place, write))
      if (outcome !== 'changed-on-disk') {
        return true
      }
    }
    // Nobody saw this stop, so it must not let the owner's next close through.
    if (automatic) {
      return false
    }
    const stoppedBefore = conflictStoppedClose.current
    conflictStoppedClose.current = true
    return stoppedBefore
  })
  const keepMine = (): Promise<BotHomeFileWrite> => {
    rebaseSoulEdit(place, disk)
    return saveSoulEdit(place, write)
  }
  const takeTheirs = (): void => dropSoulEdit(place)

  // Leaving would drop the draft "Keep mine" could keep, so Back and Escape ask first; dismissing stays.
  const confirm = useConfirmationDialog()
  useBotSettingsLeaveGuard(
    changedOnDisk
      ? async (gone) => {
          let theirs = false
          const mine = await confirm({
            title: t('settings.bots.fileChangedOnDisk', '{{file}} changed on disk.', {
              file: SOUL_FILE
            }),
            description: t(
              'bots.settingsView.soulLeaveDescription',
              'Keep your edit or use the file as it is now before you leave.'
            ),
            confirmLabel: t('settings.bots.keepMine', 'Keep mine'),
            cancelLabel: t('settings.bots.useTheirs', 'Use theirs'),
            onCancelClicked: () => {
              theirs = true
            },
            signal: gone
          })
          if (mine && !gone.aborted) {
            return (await keepMine()) === 'saved'
          }
          if (theirs) {
            takeTheirs()
          }
          return theirs
        }
      : null
  )

  return {
    draft,
    setDraft: (next) => typeSoul(place, next, disk),
    state: saving ? 'saving' : edit ? 'unsaved' : 'saved',
    changedOnDisk,
    saveDraft: () => {
      if (!changedOnDisk) {
        void saveSoulEdit(place, write)
      }
    },
    keepMine: () => void keepMine(),
    takeTheirs
  }
}
