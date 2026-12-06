import { useState, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import { translate } from '@/i18n/i18n'
import {
  AI_VAULT_BOOKMARK_NOTE_MAX_LENGTH,
  AI_VAULT_BOOKMARK_NOTES_UPDATE_REQUIRED
} from '../../../../../../shared/ai-vault/bookmarks/ai-vault-bookmarks'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  readAiVaultSessionBookmarkNote,
  setAiVaultSessionBookmarkNote
} from '../scope/ai-vault-session-bookmarks'

// One dialog for the panel: any row's menu opens it for its session.
let editing: AiVaultSession | null = null
const listeners = new Set<() => void>()

function setEditing(next: AiVaultSession | null): void {
  editing = next
  for (const listener of listeners) {
    listener()
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function openAiVaultBookmarkNoteDialog(session: AiVaultSession): void {
  setEditing(session)
}

function noteFailedMessage(error: unknown): string {
  // Matched by inclusion: IPC wraps a host error's message in its own text.
  if (error instanceof Error && error.message.includes(AI_VAULT_BOOKMARK_NOTES_UPDATE_REQUIRED)) {
    return translate(
      'aiVault.bookmarks.noteNeedsNewerHost',
      'Update Orca on the computer this client is paired with to add notes.'
    )
  }
  return translate('aiVault.bookmarks.noteFailed', "Couldn't save the note.")
}

function NoteForm({ session }: { session: AiVaultSession }): React.JSX.Element {
  const t = useTranslate()
  // Mounted per session, so the draft starts from the note the host has now.
  const [draft, setDraft] = useState(() => readAiVaultSessionBookmarkNote(session) ?? '')
  const save = (): void => {
    setEditing(null)
    setAiVaultSessionBookmarkNote(session, draft).catch((error: unknown) => {
      toast.error(noteFailedMessage(error))
    })
  }
  return (
    <form
      className="contents"
      onSubmit={(event) => {
        event.preventDefault()
        save()
      }}
    >
      <Textarea
        autoFocus
        value={draft}
        maxLength={AI_VAULT_BOOKMARK_NOTE_MAX_LENGTH}
        rows={4}
        aria-label={t('aiVault.bookmarks.noteLabel', 'Note')}
        placeholder={t('aiVault.bookmarks.notePlaceholder', 'Why you kept this session')}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault()
            save()
          }
        }}
      />
      <DialogFooter>
        <Button type="button" variant="outline" onClick={() => setEditing(null)}>
          {t('aiVault.bookmarks.noteCancel', 'Cancel')}
        </Button>
        <Button type="submit">{t('aiVault.bookmarks.noteSave', 'Save')}</Button>
      </DialogFooter>
    </form>
  )
}

export function AiVaultBookmarkNoteDialog(): React.JSX.Element {
  const t = useTranslate()
  const session = useSyncExternalStore(subscribe, () => editing)
  return (
    <Dialog open={session !== null} onOpenChange={(open) => !open && setEditing(null)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('aiVault.bookmarks.noteTitle', 'Bookmark note')}</DialogTitle>
          <DialogDescription>{session?.title}</DialogDescription>
        </DialogHeader>
        {session ? <NoteForm key={session.id} session={session} /> : null}
      </DialogContent>
    </Dialog>
  )
}
