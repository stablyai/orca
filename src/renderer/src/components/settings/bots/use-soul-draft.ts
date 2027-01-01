import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { useSaveBeforeWindowClose } from '@/app-shell/shutdown/use-save-before-window-close'
import { useSaveOnClose } from '@/app-shell/shutdown/use-save-on-close'
import { useBotSettingsLeaveGuard } from '@/components/bots/settings-view/bot-settings-leave-guard'
import { useTranslate } from '@/i18n/use-translate'
import {
  dropSoulEdit,
  leaveSoulEdit,
  saveSoulEdit,
  soulEditAt,
  subscribeToSoulEdits,
  typeSoul
} from './soul-edits'
import type { BotHomeFile } from './use-bot-home-file'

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

/** The edit of SOUL.md held under `editKey`, or the disk text without one. An editor keeps its key for life. */
export function useSoulDraft(file: BotHomeFile & { disk: string }, editKey: string): SoulDraft {
  const t = useTranslate()
  const edit = useSyncExternalStore(
    useCallback((changed) => subscribeToSoulEdits(editKey, changed), [editKey]),
    () => soulEditAt(editKey)
  )
  const { disk, write } = file
  const draft = edit?.draft ?? disk
  const saving = edit?.saving ?? null
  const landed = edit !== undefined && !saving && disk === draft
  useEffect(() => {
    // Typing since this render has made another edit of it.
    if (landed && soulEditAt(editKey) === edit) {
      dropSoulEdit(editKey)
    }
  }, [landed, edit, editKey])
  const changedOnDisk = edit !== undefined && !landed && disk !== edit.base && disk !== saving?.text

  useSaveOnClose(() => void leaveSoulEdit(editKey, write))
  // A conflict stops the first close, so its notice can be answered; the next close goes through.
  const conflictStoppedClose = useRef(false)
  useEffect(() => {
    if (!changedOnDisk) {
      conflictStoppedClose.current = false
    }
  }, [changedOnDisk])
  // The text whose failed save stopped a close; it stops only one.
  const failedTextStoppedClose = useRef<string>(undefined)
  useSaveBeforeWindowClose(draft, async (automatic, closeWaits) => {
    if (!changedOnDisk || saving) {
      const text = soulEditAt(editKey)?.draft
      const outcome = await saveSoulEdit(editKey, write)
      const stops =
        outcome === 'failed' &&
        !automatic &&
        closeWaits() &&
        // Text typed meanwhile gets its own save first.
        soulEditAt(editKey)?.draft === text &&
        failedTextStoppedClose.current !== text
      if (stops) {
        failedTextStoppedClose.current = text
        return 'stay'
      }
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
  const takeTheirs = (): void => dropSoulEdit(editKey)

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
            return (await saveSoulEdit(editKey, write, disk)) === 'saved'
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
    setDraft: (next) => {
      failedTextStoppedClose.current = undefined
      typeSoul(editKey, next, disk)
    },
    state: saving ? 'saving' : edit ? 'unsaved' : 'saved',
    changedOnDisk,
    saveDraft: () => {
      if (!changedOnDisk) {
        void saveSoulEdit(editKey, write)
      }
    },
    keepMine: () => void saveSoulEdit(editKey, write, disk),
    takeTheirs
  }
}
