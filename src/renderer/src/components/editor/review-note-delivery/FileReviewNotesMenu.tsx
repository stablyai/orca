import { useMemo, useState } from 'react'
import { MessageSquare } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import {
  findOwnedFolder,
  type DiffCommentOwner
} from '@/store/slices/diff-comments/diff-comment-owner'
import { findCopyRows } from '@/store/slices/diff-comments/worktree-diff-comments-selector'
import { selectFolderWorkspaceOnHost } from '@/store/folder-workspaces/folder-workspace-record-index'
import { pathSpellingMatcher } from '../../../../../shared/git/status/git-path-decoration'
import { lazyWorktreeHostFoldsUnicodeSpellings } from '@/runtime/hosts/platform/worktree-host-folds-unicode-spellings'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import type { DiffComment } from '../../../../../shared/file-review/diff-comment-types'
import { formatDiffComments } from '../../../../../shared/file-review/diff-comments-format'
import { getRelativePathInsideRoot, joinHostRelativeFilePath } from '@/lib/path'
import { DiffCommentsInlineList } from '../../right-sidebar/source-control/notes/diff-comments-list'
import { DiffNotesSendMenu } from '../diff/review/DiffNotesSendMenu'
import { NotesSendMenu } from './NotesSendMenu'
import { SendNotesSlot } from './SendNotesButton'
import {
  copyNotesText,
  diffNotesClearRequest,
  NotesMenuCopyClearItems,
  useClearNotesConfirm
} from './notes-copy-clear'

export function FileReviewNotesMenu({
  file,
  owner,
  comments,
  groupId
}: {
  file: OpenFile
  owner: DiffCommentOwner | null
  comments: DiffComment[]
  groupId: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const clearNotes = useClearNotesConfirm()
  const { relativePath, worktreeId } = file
  const notes = useMemo(
    () => comments.filter((note) => note.source === 'file' || note.source === 'markdown'),
    [comments]
  )
  const fileNotes = useMemo(() => {
    const matchesPath = pathSpellingMatcher(
      relativePath,
      lazyWorktreeHostFoldsUnicodeSpellings(worktreeId)
    )
    return notes.filter((note) => matchesPath(note.filePath))
  }, [notes, relativePath, worktreeId])
  const unsentNotes = useMemo(() => fileNotes.filter((note) => !note.sentAt), [fileNotes])
  if (!owner || notes.length === 0) {
    return null
  }

  const openNote = (note: DiffComment): void => {
    const state = useAppStore.getState()
    const folder = owner.kind === 'folder' ? findOwnedFolder(state, owner) : null
    const root =
      owner.kind === 'folder'
        ? folder && selectFolderWorkspaceOnHost(state, folder.id, owner.executionHostId)?.folderPath
        : findCopyRows(state, owner.worktreeId, owner.authority).at(-1)?.path
    if (!root) {
      return
    }
    const filePath = joinHostRelativeFilePath(root, note.filePath)
    if (getRelativePathInsideRoot(filePath, root) === null) {
      return
    }
    const opened = appStoreActions.openFile(
      {
        filePath,
        relativePath: note.filePath,
        worktreeId: file.worktreeId,
        language: detectLanguage(note.filePath),
        mode: 'edit',
        runtimeEnvironmentId: file.runtimeEnvironmentId,
        operationProvenance: file.operationProvenance
          ? { ...file.operationProvenance, childRepo: undefined }
          : undefined
      },
      { targetGroupId: groupId }
    )
    const revealNote = (fileId: string | undefined): void => {
      if (!fileId) {
        return
      }
      appStoreActions.setEditorViewMode(fileId, 'edit')
      appStoreActions.setMarkdownViewMode(fileId, 'source')
      appStoreActions.setScrollToDiffCommentId(note.id)
    }
    if (typeof opened === 'string') {
      revealNote(opened)
    } else {
      void opened.then(revealNote)
    }
    setOpen(false)
  }

  return (
    <>
      {unsentNotes.length > 0 ? (
        <SendNotesSlot>
          <NotesSendMenu
            owner={owner}
            worktreeId={worktreeId}
            groupId={groupId}
            modeIdParts={['file-notes', worktreeId, groupId, file.id]}
            scopes={[
              {
                id: 'file',
                label: t('auto.components.editor.DiffNotesSendMenu.f1aa04b5cf', 'This file'),
                notes: unsentNotes,
                formatPrompt: formatDiffComments
              }
            ]}
            align="start"
            batchTrigger={{ size: 'sm' }}
            menuFooter={
              <NotesMenuCopyClearItems
                onCopy={() => void copyNotesText(formatDiffComments(fileNotes))}
                onClear={() =>
                  clearNotes.requestClear(diffNotesClearRequest(owner, fileNotes, relativePath))
                }
              />
            }
            onDelivered={(delivered) =>
              void useAppStore.getState().clearDeliveredDiffComments(owner, delivered)
            }
          />
        </SendNotesSlot>
      ) : null}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button variant="ghost" size="xs" className="shrink-0">
            <MessageSquare className="size-3.5" />
            {t('components.fileReviewNotes.count', '{{count}} file notes', {
              count: notes.length,
              defaultValue_one: '{{count}} file note'
            })}
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          tone="panel"
          className="w-96 max-w-[calc(100vw-2rem)]"
          aria-label={t('components.fileReviewNotes.title', 'File review notes')}
        >
          <div className="flex items-center justify-between gap-2 border-b border-border p-2">
            <span className="text-xs font-medium">
              {t('components.fileReviewNotes.title', 'File review notes')}
            </span>
            <DiffNotesSendMenu
              owner={owner}
              worktreeId={worktreeId}
              groupId={groupId}
              comments={notes}
              batch={{ size: 'sm' }}
              requestClear={clearNotes.requestClear}
            />
          </div>
          <div className="scrollbar-sleek max-h-80 overflow-y-auto">
            <DiffCommentsInlineList
              comments={notes}
              worktreeId={file.worktreeId}
              onOpen={openNote}
              onDelete={(id) => void useAppStore.getState().deleteDiffComment(owner, id)}
              onClearFile={(filePath, ids) =>
                clearNotes.requestClear(
                  diffNotesClearRequest(
                    owner,
                    notes.filter((note) => ids.includes(note.id)),
                    filePath
                  )
                )
              }
            />
          </div>
        </PopoverContent>
      </Popover>
      {clearNotes.dialog}
    </>
  )
}
