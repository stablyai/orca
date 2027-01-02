import type { GitExecutableBitChange } from '#shared/git/status/git-status-types'
import { pathSpellingMatcher } from '#shared/git/status/git-path-decoration'
import { lazyWorktreeHostFoldsUnicodeSpellings } from '@/runtime/hosts/platform/worktree-host-folds-unicode-spellings'
import { useMemo, useRef } from 'react'
import type { ArtifactRequestSource } from '@/components/artifacts/artifact-publish-flow'
import { Copy, Eye } from 'lucide-react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useAppStoreEntry, useAppStoreKey } from '@/store/use-app-store-keys'
import { useVisibleWorktreeDiffComments } from '../../../diff-comments/use-visible-worktree-diff-comments'
import { useDiffNavigation } from '../../diff/review/diff-navigation-context'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { TooltipProvider } from '@/components/ui/tooltip'
import EditorViewToggle, {
  CSV_VIEW_MODE_METADATA,
  CUSTOM_EDITOR_SOURCE_METADATA,
  NOTEBOOK_VIEW_MODE_METADATA,
  SVG_VIEW_MODE_METADATA
} from '../../view-mode/EditorViewToggle'
import type { CustomEditorToggleValue, EditorToggleValue } from '../../view-mode/EditorViewToggle'
import { MarkdownDefaultViewContextMenu } from '../../view-mode/MarkdownDefaultViewContextMenu'
import type { EditorHeaderOpenFileState } from './editor-header'
import { DiffNotesSendMenu } from '../../diff/review/DiffNotesSendMenu'
import { SendNotesSlot } from '../../review-note-delivery/SendNotesButton'
import { useClearNotesConfirm } from '../../review-note-delivery/notes-copy-clear'
import { EditorPanelActionsMenu } from './EditorPanelActionsMenu'
import { EditorFileLocationMenuItems } from './EditorFileLocationMenuItems'
import { useTranslate } from '@/i18n/use-translate'
import { DiffHeaderControls, OpenDiffTargetButton } from './DiffHeaderControls'
import { EditorHeaderIconButton } from './EditorHeaderIconButton'
import { MarkdownTableOfContentsButton } from './MarkdownTableOfContentsButton'
import { EditorPanelHeaderPath } from './EditorPanelHeaderPath'
import { ArtifactPublishButton } from '@/components/artifacts/ArtifactPublishButton'
import { editorArtifactSourceKey } from '../editor-artifact-upload'
import { useEditorHeaderReloadControls } from '../../external-changes/reload-from-disk/EditorHeaderReloadControls'
import type { EditorReloadUi } from '../../external-changes/reload-from-disk/editor-reload-from-disk-feedback'
import { appStoreActions } from '@/store/actions'

const NO_CUSTOM_EDITOR_TITLES: Readonly<Record<CustomEditorToggleValue, string>> = {}

type EditorPanelHeaderProps = GitExecutableBitChange & {
  activeFile: OpenFile
  copiedPathVisible: boolean
  isSingleDiff: boolean
  isDiffSurface: boolean
  /** F7/Shift+F7 and the arrows can cross into an adjacent worktree file at the change boundary. */
  hasWorktreeDiffNavigation?: boolean
  isMarkdown: boolean
  isCsv: boolean
  isNotebook: boolean
  isSvg?: boolean
  /** Titles of the file's plugin editors, by toggle value; empty when none apply. */
  customEditorTitles?: Readonly<Record<CustomEditorToggleValue, string>>
  hasEditorToggle: boolean
  availableEditorToggleModes: readonly EditorToggleValue[]
  effectiveToggleValue: EditorToggleValue
  canOpenPreview: boolean
  canShowMarkdownPreview: boolean
  canShowMarkdownTableOfContents: boolean
  isMarkdownTableOfContentsDisabled: boolean
  shouldShowMarkdownExportAction: boolean
  canExportMarkdownToPdf: boolean
  showMarkdownTableOfContents: boolean
  canShowMarkdownFrontmatterToggle: boolean
  markdownFrontmatterVisible: boolean
  sideBySide: boolean
  openFileState: EditorHeaderOpenFileState
  onCopyPath: () => void
  onCopyMarkdown?: () => void
  onOpenDiffTargetFile: (preferredMarkdownViewMode?: 'rich') => void
  onOpenPreview: () => void
  onOpenMarkdownPreview: () => void
  onToggleSideBySide: () => void
  onEditorToggleChange: (next: EditorToggleValue) => void
  onToggleMarkdownTableOfContents: () => void
  onToggleMarkdownFrontmatter: () => void
  onExportMarkdownToPdf: () => void
  createArtifactRequest?: ArtifactRequestSource
  /** Reload from Disk; absent where the panel can't reload (e.g. fixtures without a panel). */
  onReloadFromDisk?: (ui?: EditorReloadUi) => void
}

export function EditorPanelHeader({
  activeFile,
  copiedPathVisible,
  isSingleDiff,
  isDiffSurface,
  hasWorktreeDiffNavigation = false,
  isMarkdown,
  isCsv,
  isNotebook,
  isSvg = false,
  customEditorTitles = NO_CUSTOM_EDITOR_TITLES,
  hasEditorToggle,
  availableEditorToggleModes,
  effectiveToggleValue,
  canOpenPreview,
  canShowMarkdownPreview,
  canShowMarkdownTableOfContents,
  isMarkdownTableOfContentsDisabled,
  shouldShowMarkdownExportAction,
  canExportMarkdownToPdf,
  showMarkdownTableOfContents,
  canShowMarkdownFrontmatterToggle,
  markdownFrontmatterVisible,
  sideBySide,
  openFileState,
  executableBitChange,
  onCopyPath,
  onCopyMarkdown,
  onOpenDiffTargetFile,
  onOpenPreview,
  onOpenMarkdownPreview,
  onToggleSideBySide,
  onEditorToggleChange,
  onToggleMarkdownTableOfContents,
  onToggleMarkdownFrontmatter,
  onExportMarkdownToPdf,
  createArtifactRequest,
  onReloadFromDisk
}: EditorPanelHeaderProps): React.JSX.Element {
  const t = useTranslate()
  const headerRef = useRef<HTMLDivElement>(null)
  const reloadControls = useEditorHeaderReloadControls(activeFile, headerRef, onReloadFromDisk)
  const { owner: commentOwner, comments: diffComments } = useVisibleWorktreeDiffComments(
    activeFile.worktreeId,
    activeFile
  )
  const activeGroupId = useAppStoreEntry('activeGroupIdByWorktree', activeFile.worktreeId)
  const clearNotes = useClearNotesConfirm()
  const hasUnsentFileNotes = useMemo(() => {
    const matchesPath = pathSpellingMatcher(
      activeFile.relativePath,
      lazyWorktreeHostFoldsUnicodeSpellings(activeFile.worktreeId)
    )
    return diffComments.some((comment) => !comment.sentAt && matchesPath(comment.filePath))
  }, [activeFile.relativePath, activeFile.worktreeId, diffComments])
  const diffWordWrap = useAppStoreKey('settings', (settings) => settings?.diffWordWrap === true)
  const diffShowWhitespace = useAppStoreKey(
    'settings',
    (settings) => settings?.diffShowWhitespace === true
  )
  const editorWordWrap = useAppStoreKey(
    'settings',
    (settings) => settings?.editorWordWrap !== false
  )
  const updateSettings = appStoreActions.updateSettings
  const { canNavigate } = useDiffNavigation()

  // Why: Markdown edit tabs expose the default view on right-click; other files keep a plain switcher.
  const canSetMarkdownDefaultView = isMarkdown && activeFile.mode === 'edit'
  const editorViewToggle = (
    <EditorViewToggle
      value={effectiveToggleValue}
      modes={availableEditorToggleModes}
      onChange={onEditorToggleChange}
      metadataOverride={
        isCsv
          ? CSV_VIEW_MODE_METADATA
          : isNotebook
            ? NOTEBOOK_VIEW_MODE_METADATA
            : isSvg
              ? SVG_VIEW_MODE_METADATA
              : Object.keys(customEditorTitles).length > 0
                ? CUSTOM_EDITOR_SOURCE_METADATA
                : undefined
      }
      customEditorTitles={customEditorTitles}
    />
  )

  return (
    <div className="editor-header" ref={headerRef}>
      <EditorPanelHeaderPath
        activeFile={activeFile}
        copiedPathVisible={copiedPathVisible}
        canShowMarkdownPreview={canShowMarkdownPreview}
        onCopyPath={onCopyPath}
        onOpenMarkdownPreview={onOpenMarkdownPreview}
        executableBitChange={executableBitChange}
      />
      {isSingleDiff && (
        <SendNotesSlot className="ml-1">
          {/* Mount the menu only for a file with unsent notes; most diff headers have none. */}
          {hasUnsentFileNotes ? (
            <DiffNotesSendMenu
              owner={commentOwner}
              worktreeId={activeFile.worktreeId}
              groupId={activeGroupId ?? activeFile.worktreeId}
              comments={diffComments}
              filePath={activeFile.relativePath}
              showFileScope
              align="start"
              batch={{ size: 'sm' }}
              requestClear={clearNotes.requestClear}
            />
          ) : null}
        </SendNotesSlot>
      )}
      {clearNotes.dialog}
      {reloadControls.headerControls}
      {canOpenPreview && (
        <TooltipProvider>
          <EditorHeaderIconButton
            label={t('auto.components.editor.EditorViewToggle.0d193dc03c', 'Preview')}
            icon={Eye}
            onClick={onOpenPreview}
          />
        </TooltipProvider>
      )}
      {isSingleDiff && (
        <OpenDiffTargetButton
          canOpen={openFileState.canOpen}
          isMarkdown={isMarkdown}
          onOpen={onOpenDiffTargetFile}
        />
      )}
      {(isDiffSurface || hasWorktreeDiffNavigation) && (
        <DiffHeaderControls
          sideBySide={sideBySide}
          onToggleSideBySide={onToggleSideBySide}
          showSideBySideToggle={isDiffSurface}
          canNavigate={canNavigate}
        />
      )}
      {hasEditorToggle &&
        !activeFile.csvPreviewOnly &&
        (canSetMarkdownDefaultView ? (
          <MarkdownDefaultViewContextMenu onSelectView={onEditorToggleChange}>
            {editorViewToggle}
          </MarkdownDefaultViewContextMenu>
        ) : (
          editorViewToggle
        ))}
      {canShowMarkdownTableOfContents && (
        <MarkdownTableOfContentsButton
          shown={showMarkdownTableOfContents}
          disabled={isMarkdownTableOfContentsDisabled}
          onToggle={onToggleMarkdownTableOfContents}
        />
      )}
      {!isDiffSurface && createArtifactRequest ? (
        <ArtifactPublishButton
          sourceKey={editorArtifactSourceKey(activeFile)}
          className="size-6 [&_svg]:size-3.5!"
          createRequest={createArtifactRequest}
        />
      ) : null}
      <EditorPanelActionsMenu
        fileLocationActions={
          activeFile.mode === 'edit' ||
          activeFile.mode === 'markdown-preview' ||
          (isSingleDiff && openFileState.canOpen) ? (
            <>
              <EditorFileLocationMenuItems file={activeFile} onCopyPath={onCopyPath} />
              {onCopyMarkdown ? (
                <DropdownMenuItem onSelect={onCopyMarkdown}>
                  <Copy />
                  {t('editor.panelHeader.copyAsMarkdown', 'Copy as Markdown')}
                </DropdownMenuItem>
              ) : null}
            </>
          ) : undefined
        }
        reloadAction={reloadControls.menuItem}
        isDiffSurface={isDiffSurface}
        diffWordWrap={diffWordWrap}
        diffShowWhitespace={diffShowWhitespace}
        editorWordWrap={editorWordWrap}
        shouldShowMarkdownExportAction={shouldShowMarkdownExportAction}
        canExportMarkdownToPdf={canExportMarkdownToPdf}
        canShowMarkdownFrontmatterToggle={canShowMarkdownFrontmatterToggle}
        markdownFrontmatterVisible={markdownFrontmatterVisible}
        onToggleDiffWordWrap={() => void updateSettings({ diffWordWrap: !diffWordWrap })}
        onToggleDiffWhitespace={() =>
          void updateSettings({ diffShowWhitespace: !diffShowWhitespace })
        }
        onToggleEditorWordWrap={() => void updateSettings({ editorWordWrap: !editorWordWrap })}
        onToggleMarkdownFrontmatter={onToggleMarkdownFrontmatter}
        onExportMarkdownToPdf={onExportMarkdownToPdf}
      />
    </div>
  )
}
