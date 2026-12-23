import type { ChangedFileOpenTarget } from '@/lib/files/open/changed-file-view'
import type { GitHubImageIntake } from '@/components/github/use-github-image-uploads'
import type { WorkspaceResource } from '@/lib/workspace/ownership/workspace-copy-owner'
import type { Dispatch, MutableRefObject, ReactNode, SetStateAction } from 'react'
import type { editor as monacoEditor } from 'monaco-editor'
import type { DecoratedDiffComment } from '../../../diff-comments/decorated-diff-comment'
import type { DiffSection } from './diff-section-types'
import type { EditorLineEnding } from '../../../../../../shared/editor/saving/editor-end-of-line'

export type DiffSectionItemProps = {
  section: DiffSection
  index: number
  isBranchMode: boolean
  sideBySide: boolean
  isDark: boolean
  sectionHeight: number | undefined
  worktreeId?: string
  /** The combined diff's tab; its review notes belong to the copy it names. */
  noteSource?: WorkspaceResource
  /** Names the tab or pull request, so a half-typed note returns only to its own diff. */
  draftScope: string
  /** The combined diff's open-file ID; Git blame is off without it. */
  blameFileId?: string
  /** The combined diff tab's new-file line ending, read once for all its editable sections. */
  newModelLineEnding?: EditorLineEnding | null
  loadSection: (index: number) => void
  loadDeferredSection?: (index: number) => void
  retrySection: (index: number) => void
  toggleSection: (index: number) => void
  openSection: (index: number) => void
  openSectionTitle: string
  onOpenPreview?: (section: DiffSection, index: number) => void
  /** Where onOpenPreview puts this section's file; null hides the preview action. */
  previewTarget?: (section: DiffSection) => ChangedFileOpenTarget | null
  renderHeaderTrailingContent?: (section: DiffSection, index: number) => ReactNode
  imageUploadAddress?: GitHubImageIntake['address']
  onAddLineComment?: (
    section: DiffSection,
    args: { lineNumber: number; startLine?: number; body: string }
  ) => Promise<boolean>
  addLineCommentLabel?: string
  addLineCommentPlaceholder?: string
  inlineComments?: readonly DecoratedDiffComment[]
  /** `lineChanges` is the open editor's own diff, or null until it is computed. */
  getCommentableLineNumbers?: (
    section: DiffSection,
    lineChanges: readonly monacoEditor.ILineChange[] | null
  ) => readonly number[] | undefined
  setSectionHeights: Dispatch<SetStateAction<Record<number, number>>>
  setSections: Dispatch<SetStateAction<DiffSection[]>>
  modifiedEditorsRef: MutableRefObject<Map<number, monacoEditor.IStandaloneCodeEditor>>
  /** `overwrite` comes only from the section's conflict bar. */
  handleSectionSaveRef: MutableRefObject<(index: number, mode?: 'overwrite') => Promise<void>>
}
