import type { MobileSessionGroups } from './mobile-session-groups'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { Save, Trash2 } from 'lucide-react-native'
import { ActionSheetModal } from '../components/sheets/ActionSheetModal'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type {
  DirtyMarkdownDraft,
  UnsavedNotes
} from '../files/session-documents/session-document-state'
import type { MobileSessionTab } from './tabs/mobile-session-tabs'
import { failToast } from '../components/feedback/fail-toast'
import { triggerError } from '../platform/haptics/haptics'

type MarkdownTab = Extract<MobileSessionTab, { type: 'markdown' }>

export type MobileSessionUnsavedNotesSheetController = Pick<
  MobileSessionGroups,
  'connection' | 'tabState' | 'documents' | 'feedback' | 'markdownActions' | 'tabSwitching'
>

/** Leaving or closing with unsaved notes: Save, Don't save or Cancel, and nothing is lost unless you say so. */
export function MobileSessionUnsavedNotesSheet({
  controller,
  onShowNote
}: {
  controller: MobileSessionUnsavedNotesSheetController
  /** Uncovers the session for a note that could not be saved. */
  onShowNote: () => void
}) {
  const t = useMobileTranslation()
  const { unsavedNotes, setUnsavedNotes } = controller.documents
  const { dropMarkdownDrafts, saveMarkdownTab } = controller.markdownActions
  const { client } = controller.connection
  const { sessionTabs, activeSessionTabId } = controller.tabState
  const { switchSessionTab } = controller.tabSwitching
  const { showToast } = controller.feedback
  const [saving, setSaving] = useState(false)
  // Bumped on every close, so a save that settles after Cancel neither goes on nor reopens anything.
  const attemptRef = useRef(0)
  const drafts = unsavedNotes?.drafts ?? []
  const single = drafts.length === 1 ? drafts[0] : null
  const noteTab = ({ tabId }: DirtyMarkdownDraft) =>
    sessionTabs.find(
      (candidate): candidate is MarkdownTab =>
        candidate.type === 'markdown' && candidate.id === tabId
    )

  // Go on only once every note saved; a failure keeps you here with its error on the note.
  const save = async ({ drafts: pending, proceed }: UnsavedNotes) => {
    const attempt = attemptRef.current
    setSaving(true)
    const saved = await Promise.all(
      pending.map((draft) => {
        const tab = noteTab(draft)
        return tab ? saveMarkdownTab(tab, { draft }) : Promise.resolve(false)
      })
    )
    if (attempt !== attemptRef.current) {
      return
    }
    setSaving(false)
    setUnsavedNotes(null)
    if (saved.every(Boolean)) {
      proceed()
      return
    }
    const failed = pending.filter((_, index) => !saved[index])
    failToast(
      showToast,
      failed.length === 1
        ? t('session.useMarkdownActions.saveNoteFailed', "Couldn't save {{name}}", {
            name: failed[0].title
          })
        : t('session.useMarkdownActions.saveNotesFailed', "Couldn't save {{count}} notes", {
            count: failed.length
          }),
      2000
    )
    const kept = failed.length === 1 ? noteTab(failed[0]) : undefined
    // Away from the computer the note could say no more than this did.
    if (kept && client?.getState() === 'connected') {
      if (kept.id !== activeSessionTabId) {
        switchSessionTab(kept)
      }
      onShowNote()
    }
  }
  // Save was tapped before leaving, so there is nothing to ask, only that save to wait for.
  const waitForSaves = useEffectEvent((notes: UnsavedNotes) => void save(notes))
  useEffect(() => {
    if (unsavedNotes?.drafts.every((draft) => draft.saving)) {
      waitForSaves(unsavedNotes)
    }
  }, [unsavedNotes])

  return (
    <ActionSheetModal
      visible={unsavedNotes != null}
      centeredTitle
      title={t('session.sheets.saveChanges', 'Save changes?')}
      message={
        single
          ? t(
              'session.sheets.editsToNoteOnPhone',
              'Your edits to {{name}} are only on this phone.',
              { name: single.title }
            )
          : t(
              'session.sheets.editsToNotesOnPhone',
              'Your edits to {{count}} notes are only on this phone.',
              { count: drafts.length }
            )
      }
      actions={[
        {
          id: 'save',
          label: single ? t('common.save', 'Save') : t('session.sheets.saveAll', 'Save all'),
          icon: Save,
          loading: saving,
          // Stays open on its spinner until every save settles.
          skipAutoClose: true,
          onPress: () => {
            if (unsavedNotes) {
              void save(unsavedNotes)
            }
          }
        },
        {
          id: 'dontSave',
          label: t('session.sheets.dontSave', 'Don’t save'),
          icon: Trash2,
          destructive: true,
          disabled: saving,
          onPress: () => {
            setUnsavedNotes(null)
            void dropMarkdownDrafts(drafts).then((dropped) => {
              if (dropped) {
                unsavedNotes?.proceed()
              } else {
                triggerError()
              }
            })
          }
        }
      ]}
      cancelLabel={t('common.cancel', 'Cancel')}
      onClose={() => {
        attemptRef.current += 1
        setSaving(false)
        setUnsavedNotes(null)
      }}
    />
  )
}
