import type { MarkdownDocument } from '../../../../../shared/file-listing/file-document'
import type { WorkspaceResource } from '@/lib/workspace/ownership/workspace-copy-owner'

export type MonacoEditorProps = {
  fileId: string
  filePath: string
  viewStateKey: string
  // Why: identifies the pane for explicit open focus handoffs; omit on surfaces that never receive one.
  viewStateId?: string
  relativePath: string
  content: string
  language: string
  onContentChange: (content: string) => void
  onSave: (content: string) => void
  revealLine?: number
  revealColumn?: number
  revealMatchLength?: number
  markdownDocuments?: MarkdownDocument[]
  worktreeId?: string
  /** The open file's tab; its review notes belong to the copy it names. */
  noteSource?: WorkspaceResource
  markdownAnnotationsEnabled?: boolean
  conflictDecorationsEnabled?: boolean
  readOnly?: boolean
  // Why: shows another tab's record read-only; never moves its cursor line or takes its reveals.
  passiveMirror?: boolean
  liveTail?: boolean
  autoHeight?: boolean
}
