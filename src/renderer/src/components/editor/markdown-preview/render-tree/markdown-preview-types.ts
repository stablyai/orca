import type { MarkdownDocument } from '../../../../../../shared/file-listing/file-document'
import type { ViewerFocusPane } from '../../commands/use-viewer-pending-focus'
import type { EditorFileOperationProvenance } from '@/lib/editor/file-operations/editor-file-operation-provenance'

export type MarkdownPreviewProps = {
  content: string
  filePath: string
  sourceFileId?: string | null
  sourceWorktreeId?: string | null
  /** Workspace-relative path of the previewed file, as the editor names it. */
  sourceRelativePath?: string | null
  sourceRuntimeEnvironmentId?: string | null
  scrollCacheKey: string
  /** The editor pane this preview fills; it takes the focus an open hands to that pane. */
  focusPane?: ViewerFocusPane | null
  initialAnchor?: string | null
  /** Called once the initial anchor was revealed or its retries ran out. */
  onInitialAnchorSettled?: () => void
  showTableOfContents?: boolean
  onCloseTableOfContents?: () => void
  markdownDocuments?: MarkdownDocument[]
  onOpenDocument?: (
    document: MarkdownDocument,
    options?: { anchor?: string | null }
  ) => void | Promise<void>
  markdownAnnotationsEnabled?: boolean
}

export type MarkdownPreviewPositionNode = {
  tagName?: string
  position?: {
    start?: { line?: number }
    end?: { line?: number }
  }
  children?: MarkdownPreviewPositionNode[]
}

export type MarkdownPreviewSourceOpenFile = {
  id: string
  filePath: string
  relativePath: string
  worktreeId: string
  runtimeEnvironmentId?: string | null
  externalSshTargetId?: string
  terminalArtifactGrantId?: string
  operationProvenance?: EditorFileOperationProvenance
  mode: string
  markdownPreviewSourceFileId?: string
}

export type MarkdownPreviewBlockRange = {
  startLine: number
  endLine: number
  /** Notes wholly inside one of these belong to that nested target (a table row) instead. */
  nestedRanges?: readonly MarkdownPreviewBlockRange[]
  /** Only notes wholly inside the range, so an enclosing block's note stays on that block. */
  containedNotesOnly?: boolean
}
