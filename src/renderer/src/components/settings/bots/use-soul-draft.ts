import { useEffect, useRef, useState } from 'react'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { useSaveBeforeWindowClose } from '@/app-shell/shutdown/use-save-before-window-close'
import { useSaveOnClose } from '@/app-shell/shutdown/use-save-on-close'
import { useBotSettingsLeaveGuard } from '@/components/bots/settings-view/bot-settings-leave-guard'
import { useTranslate } from '@/i18n/use-translate'
import type { BotHomeFile, BotHomeFileWrite } from './use-bot-home-file'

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

/** The owner's edit of SOUL.md: saved on close, and asked about when the file moved under it. */
export function useSoulDraft(file: BotHomeFile & { disk: string }): SoulDraft {
  const t = useTranslate()
  // `base` is the disk text the draft started from; disk moving away from it is someone else's write.
  const [base, setBase] = useState(file.disk)
  const [draft, setDraft] = useState(file.disk)
  // The text being written, whose arrival on disk is ours, not someone else's.
  const [saving, setSaving] = useState<string | null>(null)
  const dirty = draft !== base
  const diskMoved = file.disk !== base && file.disk !== saving
  if (diskMoved && !dirty) {
    setBase(file.disk)
    setDraft(file.disk)
  }
  const changedOnDisk = diskMoved && dirty

  // A save made while another is in flight builds on that one's text, and is needed only if the draft differs from it.
  const over = saving ?? base
  const unsaved = draft !== over
  const lastWrite = useRef<Promise<BotHomeFileWrite> | null>(null)
  const save = async (next: string, expected: string): Promise<void> => {
    setSaving(next)
    lastWrite.current = file.write(next, expected)
    if ((await lastWrite.current) === 'saved') {
      setBase(next)
    }
    setSaving((current) => (current === next ? null : current))
  }
  useSaveOnClose(unsaved && !changedOnDisk ? () => void file.write(draft, over) : null)
  // A conflict stops the first close, so its notice can be answered; the next close goes through.
  const conflictStoppedClose = useRef(false)
  useEffect(() => {
    if (!changedOnDisk) {
      conflictStoppedClose.current = false
    }
  }, [changedOnDisk])
  useSaveBeforeWindowClose(draft, async (automatic) => {
    if (!dirty && !unsaved) {
      return true
    }
    if (!changedOnDisk || saving !== null) {
      if (unsaved) {
        void save(draft, over)
      }
      if ((await lastWrite.current) !== 'changed-on-disk') {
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
  const takeTheirs = (): void => {
    setBase(file.disk)
    setDraft(file.disk)
  }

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
            return (await file.write(draft, file.disk)) === 'saved'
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
    setDraft,
    state: saving !== null ? 'saving' : dirty ? 'unsaved' : 'saved',
    changedOnDisk,
    saveDraft: () => {
      if (unsaved && !changedOnDisk) {
        void save(draft, over)
      }
    },
    keepMine: () => void save(draft, file.disk),
    takeTheirs
  }
}
