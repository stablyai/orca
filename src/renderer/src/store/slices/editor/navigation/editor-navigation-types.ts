import type { OpenFile } from '../types/open-file'
import type { OpenFileOptions } from '../types/editor-files-slice'
import type { EditorOpenLinkIntent, EditorOpenResult } from '../types/editor-open-link-intent'
import type {
  EditorNavigationPosition,
  EditorNavigationRecordOptions,
  EditorNavigationStack
} from './editor-navigation-history'

export type EditorNavigationTargetFile = Partial<
  Omit<OpenFile, 'id' | 'isDirty' | 'filePath' | 'worktreeId' | 'mode'>
>

export type EditorNavigateToOptions = EditorNavigationRecordOptions & {
  file?: EditorNavigationTargetFile
  fileId?: string
  openOptions?: OpenFileOptions
  open?: boolean
  reveal?: boolean
  matchLength?: number
  viewStateId?: string
  linkIntent?: EditorOpenLinkIntent | null
  canApply?: (result?: EditorOpenResult | null) => boolean
  beforeOpen?: (fileId: string) => void
  beforePublish?: () => void
  onApplied?: () => void
  onShown?: (result: EditorOpenResult | null) => void
}

export type EditorNavigationResult = {
  fileId: string
  result: EditorOpenResult | null
}

export type EditorNavigationSlice = {
  /** Runtime only; workspace-session persistence deliberately does not include this map. */
  editorNavigationHistoryByWorktree: Record<string, EditorNavigationStack>
  recordEditorNavigation: (
    worktreeId: string,
    path: string,
    position: EditorNavigationPosition,
    options?: EditorNavigationRecordOptions
  ) => void
  updateEditorNavigationPosition: (
    worktreeId: string,
    path: string,
    position: EditorNavigationPosition
  ) => void
  navigateTo: (
    worktreeId: string,
    path: string,
    position: EditorNavigationPosition,
    options?: EditorNavigateToOptions
  ) => EditorNavigationResult | null
  goBackEditor: (worktreeId?: string) => void
  goForwardEditor: (worktreeId?: string) => void
}
