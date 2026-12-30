import { useEffect, useRef, useState } from 'react'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { useSaveBeforeWindowClose } from '@/app-shell/shutdown/use-save-before-window-close'
import { useSaveOnClose } from '@/app-shell/shutdown/use-save-on-close'
import { useBotSettingsLeaveGuard } from '@/components/bots/settings-view/bot-settings-leave-guard'
import { signedInOrcaAccount } from '@/lib/signed-in-orca-account'
import { useTranslate } from '@/i18n/use-translate'
import type { BotHome } from './bot-home-files'
import {
  forgetKeptSoulDraft,
  keepSoulDraftUntilSaved,
  type KeptSoulDraft,
  keptSoulDraft,
  type SoulWrite
} from './kept-soul-drafts'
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
export function useSoulDraft(file: BotHomeFile & { disk: string }, home: BotHome): SoulDraft {
  const t = useTranslate()
  // The account that started the edit; another can be signed in when the page closes.
  const [account, setAccount] = useState(signedInOrcaAccount)
  const [kept] = useState(() => keptSoulDraft(home))
  const [landing] = useState(() => kept?.landing ?? null)
  // Kept by this editor's own close, which StrictMode runs once on opening too.
  const keptOnClose = useRef<KeptSoulDraft | null>(null)
  useEffect(() => {
    forgetKeptSoulDraft(kept)
    forgetKeptSoulDraft(keptOnClose.current)
  }, [kept])
  // `base` is the disk text the draft started from; disk moving away from it is someone else's write.
  const [base, setBase] = useState(kept?.base ?? file.disk)
  const [draft, setDraft] = useState(kept?.draft ?? file.disk)
  // The text being written, whose arrival on disk is ours, not someone else's.
  const [saving, setSaving] = useState(landing && kept ? kept.draft : null)
  // The closed editor's saves still run, so the disk may hold a text of the owner's that this editor never had.
  const [adopting, setAdopting] = useState(landing !== null)
  const dirty = draft !== base
  const diskMoved = !adopting && file.disk !== base && file.disk !== saving
  const sameEdit = saving === null && file.disk === draft
  if (diskMoved && (!dirty || sameEdit)) {
    setBase(file.disk)
    setDraft(file.disk)
  }
  const changedOnDisk = diskMoved && dirty && !sameEdit

  // A save made while another is in flight builds on that one's text, and is needed only if the draft differs from it.
  const unsaved = draft !== (saving ?? base)
  const lastWrite = useRef(landing)
  const write = (next: string, expected?: string): Promise<SoulWrite> => {
    const writeOver = async (over: string, maybe?: string): Promise<SoulWrite> => {
      const outcome = await file.write(next, over)
      if (outcome === 'saved') {
        return { outcome, own: next }
      }
      return { outcome, own: over, maybe: outcome === 'failed' && next !== over ? next : maybe }
    }
    const running = saving === null ? null : lastWrite.current
    lastWrite.current =
      expected === undefined && running
        ? running.then(({ own, maybe }) => writeOver(own, maybe))
        : writeOver(expected ?? base)
    return lastWrite.current
  }
  const save = async (next: string, expected?: string): Promise<BotHomeFileWrite> => {
    setSaving(next)
    const started = write(next, expected)
    const { outcome } = await started
    if (outcome === 'saved') {
      setBase(next)
    }
    if (lastWrite.current === started) {
      setSaving(null)
    }
    return outcome
  }
  const { refresh } = file
  useEffect(() => {
    void landing?.then(({ outcome, own }) => {
      setBase(own)
      setAdopting(false)
      if (lastWrite.current === landing) {
        setSaving(null)
      }
      if (outcome === 'changed-on-disk') {
        void refresh()
      }
    })
  }, [landing, refresh])
  // The draft the owner's answer to the leave question settled, before a render could show it.
  const settledDraft = useRef<string | null>(null)
  useSaveOnClose(() => {
    if ((!dirty && saving === null) || settledDraft.current === draft) {
      return
    }
    const conflict = changedOnDisk && saving === null
    const landing = conflict ? null : unsaved ? write(draft) : lastWrite.current
    keptOnClose.current = { draft, base, landing }
    void keepSoulDraftUntilSaved(home, account, keptOnClose.current)
  })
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
        void save(draft)
      }
      if ((await lastWrite.current)?.outcome !== 'changed-on-disk') {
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
            const saved = (await save(draft, file.disk)) === 'saved'
            settledDraft.current = saved ? draft : null
            return saved
          }
          if (theirs) {
            settledDraft.current = draft
            takeTheirs()
          }
          return theirs
        }
      : null
  )

  return {
    draft,
    setDraft: (next) => {
      if (!dirty) {
        setAccount(signedInOrcaAccount())
      }
      setDraft(next)
    },
    state: saving !== null ? 'saving' : dirty ? 'unsaved' : 'saved',
    changedOnDisk,
    saveDraft: () => {
      if (unsaved && !changedOnDisk) {
        void save(draft)
      }
    },
    keepMine: () => void save(draft, file.disk),
    takeTheirs
  }
}
