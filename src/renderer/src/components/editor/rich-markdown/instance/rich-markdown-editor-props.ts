import type React from 'react'
import type { MarkdownDocument } from '../../../../../../shared/file-listing/file-document'
import type { EditorFileOperationProvenance } from '@/lib/editor/file-operations/editor-file-operation-provenance'
import type { PendingMarkdownAnchor } from '@/store/slices/editor/types/pending-editor-reveal'

export type RichMarkdownEditorProps = {
  fileId: string
  viewStateId: string
  content: string
  filePath: string
  relativePath?: string
  worktreeId: string
  externalSshTargetId?: string
  runtimeEnvironmentId?: string | null
  /** The tab's captured owner; with the fields above it names the copy whose notes show. */
  operationProvenance?: EditorFileOperationProvenance
  scrollCacheKey: string
  /** Admits empty-page title + starter templates when a newly created untitled page mounts empty. */
  isEmptyUntitledPageCandidate?: boolean
  onContentChange: (content: string) => void
  /** Applies a full document source string (including optional YAML frontmatter) bypassing stripped-body join. */
  onApplyRawMarkdownDocument?: (content: string) => void
  onDirtyStateHint: (dirty: boolean) => void
  onSave: (content: string) => void
  onOpenDocLink?: (target: string) => void
  markdownDocuments?: MarkdownDocument[]
  showTableOfContents?: boolean
  onCloseTableOfContents?: () => void
  markdownAnnotationsEnabled?: boolean
  markdownAnnotationFilePath?: string
  markdownSourceLineOffset?: number
  markdownReviewContent?: string
  // Show stripped front matter below the toolbar without giving it to the rich editor.
  headerSlot?: React.ReactNode
  /** A `file.md#heading` link's heading for this view; the editor scrolls there once and consumes it. */
  pendingAnchor?: PendingMarkdownAnchor | null
  /** Called once the editor used `pendingAnchor`, found or not, so the owner can consume it. */
  onPendingAnchorSettled?: () => void
}
