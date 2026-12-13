import { useMemo, useState } from 'react'
import { MessageSquare } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import {
  findOwnedFolder,
  type DiffCommentOwner
} from '@/store/slices/diff-comments/diff-comment-owner'
import { findCopyRows } from '@/store/slices/diff-comments/worktree-diff-comments-selector'
import { selectFolderWorkspaceOnHost } from '@/store/folder-workspaces/folder-workspace-record-index'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import type { DiffComment } from '../../../../../shared/file-review/diff-comment-types'
import { getRelativePathInsideRoot, joinHostRelativeFilePath } from '@/lib/path'
import { DiffCommentsInlineList } from '../../right-sidebar/source-control/notes/diff-comments-list'
import { DiffNotesSendMenu } from '../diff/review/DiffNotesSendMenu'
import { diffNotesClearRequest, useClearNotesConfirm } from './notes-copy-clear'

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
  const notes = useMemo(
    () => comments.filter((note) => note.source === 'file' || note.source === 'markdown'),
    [comments]
  )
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
    state.setEditorViewMode(filePath, 'edit')
    state.setMarkdownViewMode(filePath, 'source')
    state.openFile(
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
    state.setScrollToDiffCommentId(note.id)
    setOpen(false)
  }

  return (
    <>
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
              worktreeId={file.worktreeId}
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
