import type { DiffCommentOwner } from '@/store/slices/diff-comments/diff-comment-owner'
import type { GitHubImageIntake } from '@/components/github/use-github-image-uploads'
import type { editor as monacoEditor } from 'monaco-editor'
import type { DraftZoneEntry } from './diff-comment-view-zone-entry'

export type DiffCommentDraft = DraftZoneEntry['draft']

export type UseDiffCommentDraftZoneArgs = {
  editor: monacoEditor.ICodeEditor | null
  monacoModelIdentity?: string
  canOpenDraft?: boolean
  captureCreateComment?: boolean
  onCreateComment?: DraftZoneEntry['createComment']
  imageUploadAddress?: GitHubImageIntake['address']
  draftPlaceholder?: string
  draftSubmitLabel?: string
  onAddCommentClick?: (args: { lineNumber: number; startLine?: number; top: number }) => void
  /** With both set, the draft can be sent to a factory agent instead of saved as a note. */
  filePath?: string
  worktreeId?: string
  commentOwner?: DiffCommentOwner | null
}

export type DiffCommentDraftZoneHandle = {
  disposeDraftZone: (focusEditor?: boolean) => void
  isDraftOpen: () => boolean
  onAddCommentClickRef: React.RefObject<
    (args: { lineNumber: number; startLine?: number; top: number }) => void
  >
}
