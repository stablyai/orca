import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { useCallback, useMemo, useState } from 'react'
import { AlertCircle, Save } from 'lucide-react'
import { computeEditorFontSize } from '../../../../../../shared/editor/editor-font-zoom'
import { NEW_IPYNB_CONTENT } from '../../../../../../shared/editor/notebooks/new-ipynb-content'
import {
  isNotebookSourceUnavailable,
  MAX_NOTEBOOK_SOURCE_VIEW_CHARS
} from '../../../../../../shared/editor/notebooks/notebook-file-size-limit'
import { basename } from '@/lib/path'
import { useAppStore } from '@/store/index'
import { editorBufferSiblingViewIds } from '@/store/slices/editor/buffers/editor-buffer-views'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useShortcutKeyDetails } from '@/lib/keyboard/useShortcutLabel'
import { useTranslate } from '@/i18n/use-translate'
import { editorShortcutMatches } from '../../commands/editor-shortcuts'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { findFirstIndexedWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { IpynbCellToolbar, IpynbToolbarButton } from '../cells/IpynbCellToolbar'
import { IpynbCellSource } from '../cells/IpynbCellEditor'
import { IpynbCellRunOutputs, IpynbCellRunPrompt } from '../outputs/IpynbCellRun'
import { IpynbKernelToolbar } from '../kernel/IpynbKernelToolbar'
import { parseIpynb } from './ipynb-parse'
import { selectHiddenNotebookOutputs } from '../outputs/ipynb-output-draw-budget'
import { hasIpynbSourceDraft, useIpynbDocumentEditing } from './useIpynbDocumentEditing'
import { getIpynbCellKey } from './ipynb-source-drafts'
import { useIpynbCellExecution } from '../kernel/useIpynbCellExecution'
import { resolveNotebookExecutionHost } from '../kernel/ipynb-execution-host'
import { useIpynbScrollRestoration } from './useIpynbScrollRestoration'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { MarkdownPreviewImageContext } from '../../markdown-preview/render-tree/MarkdownPreviewImage'
import { useDocumentImageRuntimeContext } from '../../markdown-preview/surface/use-document-image-runtime-context'
import { deriveMarkdownPreviewSourceRoot } from '../../markdown-preview/links/markdown-preview-source-routing'

type IpynbViewerProps = {
  content: string
  fileId: string
  filePath: string
  worktreeId: string
  scrollCacheKey: string
  /** The text read from disk, when `content` may be unsaved edits; decides whether Source is on. */
  loadedContent?: string
  onContentChange: (content: string) => void
  onDirtyStateHint: (dirty: boolean) => void
  onSave: (content: string) => Promise<boolean>
}

export default function IpynbViewer({
  content: fileContent,
  fileId,
  filePath,
  worktreeId,
  scrollCacheKey,
  loadedContent,
  onContentChange,
  onDirtyStateHint,
  onSave
}: IpynbViewerProps): React.JSX.Element {
  const content = fileContent === '' ? NEW_IPYNB_CONTENT : fileContent
  // Why false: this view shows only outside Source, where unsaved edits don't keep Source on.
  const isSourceAvailable = !isNotebookSourceUnavailable(loadedContent, false)
  const hasUnsavedChanges = loadedContent !== undefined && fileContent !== loadedContent
  const t = useTranslate()
  const editorFontZoomLevel = useAppStore((s) => s.editorFontZoomLevel)
  const rootPath = useAppStore(
    (s) => findFirstIndexedWorktree(selectWorktreesByRepo(s), worktreeId)?.path ?? null
  )
  const executionHost = useAppStore((s) => resolveNotebookExecutionHost(s, worktreeId))
  const openFile = useAppStore((s) => s.openFiles.find((file) => file.id === fileId))
  // Markdown cell images resolve against the notebook like a .md preview's do, on the same host.
  const { runtimeContext: documentRuntimeContext } = useDocumentImageRuntimeContext({
    filePath,
    worktreeId,
    // Why: folder workspaces are not indexed worktrees; derive their root as the .md preview does.
    worktreeRoot:
      rootPath ??
      (worktreeId ? deriveMarkdownPreviewSourceRoot(filePath, openFile?.relativePath) : null),
    runtimeEnvironmentId: openFile?.runtimeEnvironmentId,
    externalSshTargetId: openFile?.externalSshTargetId
  })
  // Why: with no root, undefined would read a runtime-owned file's images off the client disk.
  // null reads nothing; https images and attachments bypass the owner check in the cell.
  const imageRuntimeContext =
    documentRuntimeContext === undefined && openFile?.runtimeEnvironmentId?.trim()
      ? null
      : documentRuntimeContext
  const imageContext = useMemo(
    () => ({ imageContext: { filePath, runtimeContext: imageRuntimeContext } }),
    [filePath, imageRuntimeContext]
  )
  const [editingCellKey, setEditingCellKey] = useState<string | null>(null)
  const parsed = useMemo(() => {
    try {
      return { notebook: parseIpynb(content), error: null as string | null }
    } catch (error) {
      return {
        notebook: null,
        // Translated at render so the fallback follows the UI language without reparsing.
        error: error instanceof Error ? error.message : null
      }
    }
  }, [content])
  const hiddenOutputs = useMemo(
    () => (parsed.notebook ? selectHiddenNotebookOutputs(parsed.notebook.cells) : null),
    [parsed.notebook]
  )
  const deactivateEditor = useCallback((): void => setEditingCellKey(null), [])
  // Why: a file too large for Source forces this view while the stored mode can still say Source,
  // and an unsaved edit there would turn Source back on. Edits made here record this view first,
  // also in the file's other tabs that the draft reaches and that are forced here too.
  const commitNotebookEdit = useCallback(
    (nextContent: string): void => {
      const state = useAppStore.getState()
      const sourceUnavailable = isNotebookSourceUnavailable(loadedContent, false)
      for (const viewId of new Set([fileId, ...editorBufferSiblingViewIds(state, fileId)])) {
        if (state.markdownViewMode[viewId] !== 'source') {
          continue
        }
        // A tab already holding unsaved edits in Source shows Source and keeps it.
        if (viewId === fileId || (sourceUnavailable && state.editorDrafts[viewId] === undefined)) {
          state.setMarkdownViewMode(viewId, 'rich')
        }
      }
      onContentChange(nextContent)
    },
    [fileId, loadedContent, onContentChange]
  )
  const {
    rootRef,
    setRootRef,
    flushOnFocusLeave,
    sourceDrafts,
    flushSourceDrafts,
    applyContent,
    updateCellSource,
    updateCellKind,
    insertCell,
    moveCell,
    deleteCell
  } = useIpynbDocumentEditing({
    content,
    fileId,
    notebook: parsed.notebook,
    onContentChange: commitNotebookEdit,
    onDirtyStateHint,
    onDeactivateEditor: deactivateEditor
  })
  const execution = useIpynbCellExecution({
    filePath,
    worktreeId,
    rootPath,
    flushSourceDrafts,
    applyContent
  })
  useIpynbScrollRestoration(rootRef, scrollCacheKey, parsed.notebook !== null)
  const saveShortcut = useShortcutKeyDetails('editor.save')
  const fontSize = computeEditorFontSize(13, editorFontZoomLevel)

  const saveNotebook = useCallback(async (): Promise<void> => {
    const latestContent = flushSourceDrafts()
    await onSave(latestContent)
  }, [flushSourceDrafts, onSave])

  const handleNotebookKeyDownCapture = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>): void => {
      if (event.repeat || !editorShortcutMatches('editor.save', event)) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      void saveNotebook()
    },
    [saveNotebook]
  )

  // Shift+Enter runs a cell and moves to the next; Cmd/Ctrl+Enter runs it in place.
  const handleCellKeyDownCapture = (
    event: React.KeyboardEvent<HTMLElement>,
    index: number
  ): void => {
    const mod = getShortcutPlatform() === 'darwin' ? event.metaKey : event.ctrlKey
    if (
      isImeOwnedKeyboardEvent(event) ||
      event.key !== 'Enter' ||
      event.altKey ||
      event.shiftKey === mod
    ) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    execution.runCell(index)
    if (event.shiftKey) {
      // Focusing the next cell's preview also ends editing here, so repeated presses walk the notebook.
      event.currentTarget.nextElementSibling?.querySelector<HTMLElement>('[tabindex="0"]')?.focus()
    }
  }

  if (parsed.error || !parsed.notebook) {
    return (
      <div className="flex h-full items-center justify-center bg-editor-surface p-6 text-sm text-muted-foreground">
        <div className="flex max-w-md items-start gap-3 rounded-md border border-border bg-background p-4">
          <AlertCircle className="mt-0.5 size-4 text-destructive" />
          <div>
            {/* Too large for Source, so Orca can't fix it; this view offers no edit or save. */}
            {isSourceAvailable ? (
              <>
                <div className="font-medium text-foreground">
                  {t('auto.components.editor.IpynbViewer.c1601b23b2', 'Unable to render notebook')}
                </div>
                <div className="mt-1">
                  {parsed.error ??
                    t('auto.components.editor.IpynbViewer.invalidNotebook', 'Invalid notebook')}
                </div>
                <div className="mt-1">
                  {t(
                    'auto.components.editor.IpynbViewer.invalidNotebookSourceHint',
                    'Switch to Source to fix it.'
                  )}
                </div>
              </>
            ) : (
              <>
                <div className="font-medium text-foreground">
                  {t(
                    'auto.components.editor.IpynbViewer.invalidLargeNotebook.title',
                    "{{name}} isn't a valid notebook",
                    { name: basename(filePath) }
                  )}
                </div>
                <div className="mt-1">
                  {hasUnsavedChanges
                    ? t(
                        'auto.components.editor.IpynbViewer.invalidLargeNotebook.unsavedDescription',
                        "Your unsaved changes aren't valid notebook JSON, and the file is over {{limit}} MB, too large to fix in Orca. Save them, then fix the file in an external editor, or reload from disk to discard them.",
                        { limit: MAX_NOTEBOOK_SOURCE_VIEW_CHARS / (1024 * 1024) }
                      )
                    : t(
                        'auto.components.editor.IpynbViewer.invalidLargeNotebook.description',
                        "It's over {{limit}} MB, too large to fix in Orca. Fix it in an external editor, then reopen it.",
                        { limit: MAX_NOTEBOOK_SOURCE_VIEW_CHARS / (1024 * 1024) }
                      )}
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    )
  }

  const { notebook } = parsed
  // Kernels are local Python only; other notebooks still render and edit.
  const canRun = notebook.language === 'python' && executionHost === 'local'
  return (
    <div
      data-ipynb-viewport
      ref={setRootRef}
      className="h-full min-h-0 overflow-auto bg-editor-surface scrollbar-editor"
      style={{ fontSize }}
      onKeyDownCapture={handleNotebookKeyDownCapture}
      onBlur={flushOnFocusLeave}
    >
      <div
        data-ipynb-header
        className="sticky top-0 z-10 flex items-center gap-3 border-b border-border/60 bg-background/95 px-4 py-2 text-xs text-muted-foreground backdrop-blur"
      >
        <span className="font-medium text-foreground">{filePath.split(/[/\\]/).pop()}</span>
        <span>
          {t('auto.components.editor.IpynbViewer.cellCount', '{{count}} cells', {
            count: notebook.cells.length,
            defaultValue_one: '{{count}} cell'
          })}
        </span>
        <span>{notebook.language}</span>
        <div className="ml-auto flex items-center gap-2">
          {canRun ? (
            <IpynbKernelToolbar
              filePath={filePath}
              rootPath={rootPath}
              onRunAll={() => execution.runAll(notebook.cells.length)}
              onClearAll={execution.clearAllOutputs}
            />
          ) : null}
          <IpynbToolbarButton
            label={t('auto.components.editor.IpynbViewer.15ec40a735', 'Save notebook')}
            shortcut={saveShortcut}
            onClick={() => void saveNotebook()}
          >
            <Save className="size-3.5" />
          </IpynbToolbarButton>
        </div>
      </div>
      <MarkdownPreviewImageContext value={imageContext}>
        <div className="mx-auto flex max-w-[980px] flex-col gap-2 py-5 pr-5 pl-2">
          {notebook.cells.length === 0 ? (
            <div className="flex items-center justify-center rounded-md border border-border bg-background p-8 text-sm text-muted-foreground">
              {t('auto.components.editor.IpynbViewer.d6f37a640b', 'Empty notebook')}
            </div>
          ) : (
            notebook.cells.map((cell, index) => {
              const cellKey = getIpynbCellKey(cell, index)
              const source = hasIpynbSourceDraft(sourceDrafts, cellKey)
                ? (sourceDrafts[cellKey] ?? '')
                : cell.source
              return (
                <section
                  key={cellKey}
                  className="group relative flex gap-2 py-1.5"
                  onKeyDownCapture={(event) => handleCellKeyDownCapture(event, index)}
                >
                  {/* Mirrors the code surface's border and padding so the count shares the first line's box. */}
                  <div className="flex w-12 shrink-0 justify-center border-y border-transparent py-1">
                    {cell.kind === 'code' ? (
                      <IpynbCellRunPrompt
                        filePath={filePath}
                        cellKey={cellKey}
                        executionCount={cell.executionCount}
                        onRun={() => execution.runCell(index)}
                      />
                    ) : null}
                  </div>
                  <div className="min-w-0 flex-1">
                    <IpynbCellSource
                      modelKey={
                        cell.id === null ? null : JSON.stringify([fileId, scrollCacheKey, cell.id])
                      }
                      cell={cell}
                      source={source}
                      active={editingCellKey === cellKey}
                      onActivate={() => setEditingCellKey(cellKey)}
                      onDeactivate={() =>
                        setEditingCellKey((current) => (current === cellKey ? null : current))
                      }
                      onChange={(nextSource) => updateCellSource(index, nextSource)}
                    />
                    <IpynbCellRunOutputs
                      filePath={filePath}
                      cellKey={cellKey}
                      cell={cell}
                      hiddenOutputs={hiddenOutputs}
                    />
                  </div>
                  <IpynbCellToolbar
                    kind={cell.kind}
                    canMoveUp={index > 0}
                    canMoveDown={index < notebook.cells.length - 1}
                    onKindChange={(kind) => updateCellKind(index, kind)}
                    onInsert={(offset, kind) => insertCell(index + offset, kind)}
                    onMove={(direction) => moveCell(index, direction)}
                    onDelete={() => deleteCell(index)}
                  />
                </section>
              )
            })
          )}
        </div>
      </MarkdownPreviewImageContext>
      <Dialog
        open={execution.pendingRun !== null}
        onOpenChange={(open) => {
          if (!open) {
            execution.cancelPendingRun()
          }
        }}
      >
        <DialogContent surface="security" className="max-w-md sm:max-w-md" showCloseButton={false}>
          <DialogHeader>
            <DialogTitle className="text-sm">
              {t('auto.components.editor.IpynbViewer.9e06ae5d36', 'Run Notebook Code?')}
            </DialogTitle>
            <DialogDescription className="text-xs">
              {t(
                'auto.components.editor.IpynbViewer.10ed04a685',
                'Notebook cells execute local Python on this machine from the notebook folder. Only run cells from files you trust.'
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" size="sm" onClick={execution.cancelPendingRun}>
              {t('auto.components.editor.IpynbViewer.7f0d7077c6', 'Cancel')}
            </Button>
            <Button type="button" size="sm" autoFocus onClick={execution.confirmPendingRun}>
              {t('auto.components.editor.IpynbViewer.859bf9fc21', 'Run cell')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
