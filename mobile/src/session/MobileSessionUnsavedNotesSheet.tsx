import type { MobileSessionGroups } from './mobile-session-groups'
import { useRef, useState } from 'react'
import { Save, Trash2 } from 'lucide-react-native'
import { ActionSheetModal } from '../components/sheets/ActionSheetModal'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { UnsavedNotes } from '../files/session-documents/session-document-state'
import type { MobileSessionTab } from './tabs/mobile-session-tabs'
import { failToast } from '../components/feedback/fail-toast'

type MarkdownTab = Extract<MobileSessionTab, { type: 'markdown' }>

export type MobileSessionUnsavedNotesSheetController = Pick<
  MobileSessionGroups,
  'tabState' | 'documents' | 'feedback' | 'markdownActions'
>

/** Leaving or closing with unsaved notes: Save, Don't save or Cancel, and nothing is lost unless you say so. */
export function MobileSessionUnsavedNotesSheet({
  controller
}: {
  controller: MobileSessionUnsavedNotesSheetController
}) {
  const t = useMobileTranslation()
  const { unsavedNotes, setUnsavedNotes } = controller.documents
  const { dropMarkdownDrafts, saveMarkdownTab } = controller.markdownActions
  const { sessionTabs } = controller.tabState
  const { showToast } = controller.feedback
  const [saving, setSaving] = useState(false)
  // Bumped on every close, so a save that settles after Cancel neither goes on nor reopens anything.
  const attemptRef = useRef(0)
  const drafts = unsavedNotes?.drafts ?? []
  const single = drafts.length === 1 ? drafts[0] : null

  // Go on only once every note saved; a failure keeps you here with its error on the note.
  const save = async ({ drafts: pending, proceed }: UnsavedNotes) => {
    const attempt = attemptRef.current
    const saved = await Promise.all(
      pending.map((draft) => {
        const tab = sessionTabs.find(
          (candidate): candidate is MarkdownTab =>
            candidate.type === 'markdown' && candidate.id === draft.tabId
        )
        return tab ? saveMarkdownTab(tab) : Promise.resolve(false)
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
  }

  return (
    <ActionSheetModal
      visible={unsavedNotes != null}
      centeredTitle
      title={
        single
          ? t('session.sheets.saveChangesTo', 'Save changes to {{name}}?', { name: single.title })
          : t('session.sheets.saveChangesToNotes', 'Save changes to {{count}} notes?', {
              count: drafts.length
            })
      }
      message={t('session.sheets.editsOnPhone', 'Your edits are only on this phone.')}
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
              setSaving(true)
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
            dropMarkdownDrafts(drafts)
            unsavedNotes?.proceed()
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
