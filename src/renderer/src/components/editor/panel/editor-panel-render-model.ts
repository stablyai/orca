import { detectLanguage } from '#shared/editor-language/editor-language-detect'
import { canPreviewLanguage, isServerTemplateFilePath } from '@/lib/browser/documents/file-preview'
import type { useAppStore } from '@/store/index'
import type { MarkdownViewMode, OpenFile } from '@/store/slices/editor/types/open-file'
import type { MarkdownDefaultViewMode } from '#shared/editor/markdown/markdown-default-view-mode'
import {
  canOpenMarkdownPreview,
  getEditorToggleModes
} from '../view-mode/markdown-preview-controls'
import {
  getDefaultMarkdownViewMode,
  getEditorViewLanguage,
  getMarkdownViewModes
} from '@/lib/editor/view-state/markdown-view-modes'
import { getEditorHeaderOpenFileState } from './header/editor-header'
import type { EditorToggleValue } from '../view-mode/EditorViewToggle'
import type { FileContent } from '../loading/editor-panel-content-types'
import { canToggleChangesModeForFile } from '../view-mode/editor-panel-file-mode'
import {
  getMarkdownRenderMode,
  type MarkdownRenderState
} from '../markdown/render-mode/markdown-render-mode'
import { getCachedMarkdownRichModeEligibility } from '../markdown/render-mode/markdown-rich-mode-eligibility-cache'
import { exceedsMarkdownRichModeSizeLimit } from '../markdown/render-mode/markdown-rich-size-limit'
import {
  customEditorToggleValue,
  resolveCustomEditorToggle,
  type CustomEditorToggle
} from '../view-mode/custom-editor-toggle'
import type {
  ActivePluginCustomEditor,
  CustomEditorViewChoice
} from '@/store/plugins/file-editors/plugin-custom-editors'
import { NOTEBOOK_RAW_TEXT_MAX_CHARS } from '#shared/editor/notebooks/notebook-size-limits'

type StoreState = ReturnType<typeof useAppStore.getState>

type EditorPanelRenderModelParams = {
  activeFile: OpenFile
  fileContents: Record<string, FileContent>
  editorDrafts: StoreState['editorDrafts']
  gitStatusEntries: StoreState['gitStatusByWorktree'][string] | undefined
  gitBranchEntries: StoreState['gitBranchChangesByWorktree'][string] | undefined
  markdownViewMode: StoreState['markdownViewMode']
  markdownDefaultViewMode?: MarkdownDefaultViewMode
  markdownRichModeSizeOverridden: boolean
  isChangesMode: boolean
  /** F7/Shift+F7 can cross into an adjacent worktree file at the change boundary. */
  hasWorktreeDiffNavigation?: boolean
  hasGitBaseline: boolean
  canOpenWorkspaceFileBrowser: boolean
  /** Enabled plugins' editors for this file, in priority order. */
  customEditors?: readonly ActivePluginCustomEditor[]
  customEditorChoice?: CustomEditorViewChoice
}

const COMBINED_DIFF_SOURCES: ReadonlySet<OpenFile['diffSource']> = new Set([
  'combined-all',
  'combined-uncommitted',
  'combined-branch',
  'combined-commit'
])

const isCombinedDiffSource = (source: OpenFile['diffSource']) => COMBINED_DIFF_SOURCES.has(source)

function findWorktreeEntry(
  { mode, diffSource, relativePath }: OpenFile,
  entries: NonNullable<EditorPanelRenderModelParams['gitStatusEntries']>
) {
  if (mode !== 'diff' || (diffSource !== 'staged' && diffSource !== 'unstaged')) {
    return null
  }
  return entries.find((entry) => entry.path === relativePath && entry.area === diffSource) ?? null
}

function findEligibleCustomEditors(
  editors: readonly ActivePluginCustomEditor[],
  {
    activeFile,
    content,
    textBlocked
  }: {
    activeFile: OpenFile
    content: FileContent | undefined
    /** The whole text is not available to an editor: a read-only tab or an oversized notebook. */
    textBlocked: boolean
  }
): ActivePluginCustomEditor[] {
  const contentReady =
    content !== undefined &&
    !content.loadError &&
    content.csvPreview === undefined &&
    activeFile.conflict?.kind !== 'conflict-placeholder'
  // Read-only tabs and conflicted text keep raw source, as for every other rich view.
  const textEligible =
    contentReady && !textBlocked && content.isBinary !== true && activeFile.conflict === undefined
  // Bytes editors honor read-only themselves, so they open read-only tabs too; they need a pageable route.
  const bytesEligible = contentReady && content.byteSource !== undefined
  return editors.filter((editor) => (editor.contentKind === 'bytes' ? bytesEligible : textEligible))
}

const isLoadedText = (content: FileContent | undefined): content is FileContent =>
  content !== undefined && content.isBinary !== true && !content.loadError

/** `content` is the edit tab's own content, so it is undefined in every other mode. */
const canRenderInlineMarkdown = (file: OpenFile, content: FileContent | undefined): boolean =>
  isLoadedText(content) &&
  file.conflict?.kind !== 'conflict-placeholder' &&
  file.conflict?.conflictStatus !== 'unresolved'

/** Conflict markers break every rich view, so these tabs show the colored source until the conflict ends. */
const showsConflictSource = (file: OpenFile, language: string): boolean =>
  file.mode === 'edit' &&
  file.conflict?.conflictStatus === 'unresolved' &&
  (language === 'markdown' ||
    file.conflict.conflictKind === 'both_modified' ||
    file.conflict.conflictKind === 'both_added')

function readInlineMarkdownRenderState(
  content: string,
  viewMode: MarkdownViewMode,
  sizeOverridden: boolean
): MarkdownRenderState {
  const richModeEligibility =
    viewMode === 'rich' ? getCachedMarkdownRichModeEligibility({ content, sizeOverridden }) : null
  const richModeUnsupportedMessage = richModeEligibility?.unsupportedMessage ?? null
  return {
    renderMode: getMarkdownRenderMode({
      exceedsRichModeSizeLimit: richModeEligibility?.exceedsSizeLimit ?? false,
      hasRichModeUnsupportedContent: richModeUnsupportedMessage !== null,
      viewMode
    }),
    richModeUnsupportedMessage
  }
}

function canExportMarkdownPreview(
  file: OpenFile,
  content: FileContent | undefined,
  drafts: StoreState['editorDrafts']
): boolean {
  return (
    isLoadedText(content) &&
    !exceedsMarkdownRichModeSizeLimit(
      drafts[file.markdownPreviewSourceFileId ?? file.filePath] ?? content.content
    )
  )
}

function canExportInlineMarkdown(
  file: OpenFile,
  content: FileContent | undefined,
  drafts: StoreState['editorDrafts'],
  renderState: MarkdownRenderState | null
): boolean {
  if (
    !isLoadedText(content) ||
    renderState === null ||
    renderState.renderMode === 'source' ||
    file.conflict?.conflictStatus === 'unresolved'
  ) {
    return false
  }
  return (
    renderState.renderMode !== 'preview' ||
    !exceedsMarkdownRichModeSizeLimit(drafts[file.id] ?? content.content)
  )
}

export function getEditorPanelRenderModel({
  activeFile,
  fileContents,
  editorDrafts,
  gitStatusEntries,
  gitBranchEntries,
  markdownViewMode,
  markdownDefaultViewMode,
  markdownRichModeSizeOverridden,
  isChangesMode,
  hasWorktreeDiffNavigation = false,
  hasGitBaseline,
  canOpenWorkspaceFileBrowser,
  customEditors = [],
  customEditorChoice
}: EditorPanelRenderModelParams) {
  const combinedDiffSource = isCombinedDiffSource(activeFile.diffSource)
  const isCombinedDiff = activeFile.mode === 'diff' && combinedDiffSource
  const isSingleDiff =
    activeFile.mode === 'diff' && activeFile.diffSource !== undefined && !combinedDiffSource
  // Why: diff drafts vanish on save, so shebang detection there would flicker; diffs stay name-based.
  const resolvedLanguage =
    activeFile.mode === 'diff'
      ? detectLanguage(activeFile.relativePath)
      : detectLanguage(
          activeFile.filePath,
          editorDrafts[activeFile.id] ?? fileContents[activeFile.id]?.content
        )
  // Read-only artifact tabs require raw source viewers; retain real-language tokenization while suppressing rich/preview modes and their editing affordances.
  const rawReadOnly = activeFile.mode === 'edit' && activeFile.readOnly === true
  const viewerLanguage = rawReadOnly
    ? 'plaintext'
    : getEditorViewLanguage(activeFile.filePath, resolvedLanguage)
  const worktreeEntries = gitStatusEntries ?? []
  const branchEntries = gitBranchEntries ?? []
  const matchingWorktreeEntry = findWorktreeEntry(activeFile, worktreeEntries)
  const matchingBranchEntry =
    activeFile.mode === 'diff' && activeFile.diffSource === 'branch'
      ? (branchEntries.find((entry) => entry.path === activeFile.relativePath) ?? null)
      : null
  const openFileState = getEditorHeaderOpenFileState(
    activeFile,
    matchingWorktreeEntry,
    matchingBranchEntry
  )
  // Why: raw-text views keep the text file limit; a larger notebook shows only the notebook view.
  const notebookOverTextLimit =
    viewerLanguage === 'notebook' &&
    (editorDrafts[activeFile.id] ?? fileContents[activeFile.id]?.content ?? '').length >
      NOTEBOOK_RAW_TEXT_MAX_CHARS
  const viewTarget = {
    language: viewerLanguage,
    mode: activeFile.mode,
    diffSource: activeFile.diffSource
  }
  const sourceOnly = !notebookOverTextLimit && showsConflictSource(activeFile, viewerLanguage)
  const markdownViewModes = getMarkdownViewModes(viewTarget)
  const hasViewModeToggle = markdownViewModes.length > 0
  const defaultMarkdownViewMode = sourceOnly
    ? 'source'
    : getDefaultMarkdownViewMode(viewTarget, markdownDefaultViewMode)
  const storedMarkdownViewMode =
    notebookOverTextLimit || sourceOnly ? undefined : markdownViewMode[activeFile.id]
  const mdViewMode: MarkdownViewMode =
    hasViewModeToggle &&
    storedMarkdownViewMode !== undefined &&
    markdownViewModes.includes(storedMarkdownViewMode)
      ? storedMarkdownViewMode
      : defaultMarkdownViewMode
  const editorToggleModes = getEditorToggleModes(viewTarget).filter(
    (mode) => !sourceOnly || mode !== 'rich'
  )
  const isBinaryEditSurface =
    activeFile.mode === 'edit' && fileContents[activeFile.id]?.isBinary === true
  const availableEditorToggleModes =
    isBinaryEditSurface || !hasGitBaseline || !canToggleChangesModeForFile(activeFile)
      ? editorToggleModes.filter((mode) => mode !== 'changes')
      : editorToggleModes
  const inlineFileContent = activeFile.mode === 'edit' ? fileContents[activeFile.id] : undefined
  const eligibleCustomEditors = findEligibleCustomEditors(customEditors, {
    activeFile,
    content: inlineFileContent,
    textBlocked: rawReadOnly || notebookOverTextLimit
  })
  const customEditorToggle: CustomEditorToggle | null = resolveCustomEditorToggle({
    editors: eligibleCustomEditors,
    choice: customEditorChoice,
    eligible: eligibleCustomEditors.length > 0,
    sourceModes: availableEditorToggleModes
  })
  const activeCustomEditor = isChangesMode ? null : (customEditorToggle?.active ?? null)
  const effectiveToggleValue: EditorToggleValue = isChangesMode
    ? 'changes'
    : activeCustomEditor
      ? customEditorToggleValue(activeCustomEditor)
      : hasViewModeToggle
        ? mdViewMode
        : 'edit'
  const toggleModes = customEditorToggle?.modes ?? availableEditorToggleModes
  const inlineMarkdownContent =
    activeFile.mode === 'edit'
      ? (editorDrafts[activeFile.id] ?? fileContents[activeFile.id]?.content ?? null)
      : null
  const shouldShowMarkdownExportAction =
    viewerLanguage === 'markdown' &&
    (activeFile.mode === 'edit' || activeFile.mode === 'markdown-preview')
  const inlineMarkdownRenderState =
    viewerLanguage === 'markdown' &&
    inlineMarkdownContent !== null &&
    !isChangesMode &&
    canRenderInlineMarkdown(activeFile, inlineFileContent)
      ? readInlineMarkdownRenderState(
          inlineMarkdownContent,
          mdViewMode,
          markdownRichModeSizeOverridden
        )
      : null
  const canExportMarkdownToPdf =
    shouldShowMarkdownExportAction &&
    (activeFile.mode === 'markdown-preview'
      ? canExportMarkdownPreview(activeFile, fileContents[activeFile.id], editorDrafts)
      : !isChangesMode &&
        canExportInlineMarkdown(
          activeFile,
          fileContents[activeFile.id],
          editorDrafts,
          inlineMarkdownRenderState
        ))
  return {
    isSingleDiff,
    isDiffSurface: isSingleDiff || isChangesMode,
    isChangesMode,
    hasWorktreeDiffNavigation,
    isCombinedDiff,
    worktreeEntries,
    resolvedLanguage,
    openFileState,
    executableBitChange: matchingWorktreeEntry?.executableBitChange,
    isMarkdown: viewerLanguage === 'markdown',
    isMermaid: viewerLanguage === 'mermaid',
    isSvg: viewerLanguage === 'svg',
    isCsv: viewerLanguage === 'csv' || viewerLanguage === 'tsv',
    isNotebook: viewerLanguage === 'notebook',
    // Preview reads disk; exclude deleted modified sides and historical commit snapshots that may not match it.
    canOpenPreview:
      canOpenWorkspaceFileBrowser &&
      canPreviewLanguage(viewerLanguage) &&
      !isServerTemplateFilePath(activeFile.filePath) &&
      (activeFile.mode === 'edit' || (isSingleDiff && openFileState.canOpen)),
    mdViewMode,
    hasViewModeToggle,
    availableEditorToggleModes: toggleModes,
    hasEditorToggle: !notebookOverTextLimit && toggleModes.length > 1,
    effectiveToggleValue,
    customEditors: customEditorToggle?.editors ?? [],
    customEditorTitles: Object.fromEntries(
      (customEditorToggle?.editors ?? []).map((editor) => [
        customEditorToggleValue(editor),
        editor.title
      ])
    ),
    activeCustomEditor,
    isMarkdownTableOfContentsDisabled: hasViewModeToggle && mdViewMode === 'source',
    shouldShowMarkdownExportAction,
    canExportMarkdownToPdf,
    inlineMarkdownRenderState,
    canShowMarkdownTableOfContents:
      viewerLanguage === 'markdown' &&
      activeCustomEditor === null &&
      (hasViewModeToggle || activeFile.mode === 'markdown-preview'),
    canShowMarkdownPreview: canOpenMarkdownPreview(viewTarget)
  }
}
