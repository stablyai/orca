// @protected-copy: this viewer asks before it runs a notebook's code.
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { useCallback, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import type { editor } from 'monaco-editor'
import { AlertCircle } from 'lucide-react'
import { computeEditorFontSize } from '#shared/editor/editor-font-zoom'
import { NEW_IPYNB_CONTENT } from '#shared/editor/notebooks/new-ipynb-content'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { editorShortcutMatches } from '../../commands/editor-shortcuts'
import { useViewerPendingFocus } from '../../commands/use-viewer-pending-focus'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { getWorkspacePath } from '@/lib/workspace/ownership/workspace-path'
import { IpynbCellToolbar } from '../cells/IpynbCellToolbar'
import { IpynbCellSource } from '../cells/IpynbCellEditor'
import { IpynbCellRunOutputs, IpynbCellRunPrompt } from '../outputs/IpynbCellRun'
import { cellsPastOutputDrawBudget } from '../outputs/ipynb-output-draw-budget'
import { IpynbHeader } from './IpynbHeader'
import { parseIpynb, type ParsedIpynb } from '@/lib/editor/notebook/ipynb-parse'
import { hasIpynbSourceDraft, useIpynbDocumentEditing } from './useIpynbDocumentEditing'
import { getIpynbCellKey } from './ipynb-source-drafts'
import {
  followIpynbEditingCell,
  retainedIpynbEditingCell,
  useIpynbEditingCellRetention
} from './useIpynbEditingCell'
import { useIpynbCellExecution } from '../kernel/useIpynbCellExecution'
import { resolveNotebookExecutionHost } from '../kernel/ipynb-execution-host'
import { IpynbRunConfirmation } from './IpynbRunConfirmation'
import { useIpynbImageContext } from './useIpynbImageContext'
import { useIpynbLineReveal } from './use-ipynb-line-reveal'
import { useIpynbScrollRestoration } from './useIpynbScrollRestoration'
import type { PendingEditorReveal } from '@/store/slices/editor/types/pending-editor-reveal'
import { MarkdownPreviewImageContext } from '../../markdown-preview/render-tree/MarkdownPreviewImage'

type IpynbViewerProps = {
  content: string
  fileId: string
  filePath: string
  worktreeId: string
  viewStateId: string
  scrollCacheKey: string
  reveal?: PendingEditorReveal | null
  onContentChange: (content: string) => void
  onDirtyStateHint: (dirty: boolean) => void
  onSave: (content: string) => Promise<boolean>
}

export default function IpynbViewer({
  content: fileContent,
  fileId,
  filePath,
  worktreeId,
  viewStateId,
  scrollCacheKey,
  reveal = null,
  onContentChange,
  onDirtyStateHint,
  onSave
}: IpynbViewerProps): React.JSX.Element {
  const content = fileContent === '' ? NEW_IPYNB_CONTENT : fileContent
  const t = useTranslate()
  const editorFontZoomLevel = useAppStoreKey('editorFontZoomLevel')
  const rootPath = useAppStore((s) => getWorkspacePath(s, worktreeId))
  const executionHost = useAppStore((s) => resolveNotebookExecutionHost(s, worktreeId))
  const imageContext = useIpynbImageContext({ fileId, filePath, worktreeId, rootPath })
  const parsed = useMemo(() => {
    try {
      const notebook = parseIpynb(content)
      const hiddenOutputs = cellsPastOutputDrawBudget(content.length, notebook.cells)
      return { notebook, hiddenOutputs, error: null as string | null }
    } catch (error) {
      return {
        notebook: null,
        hiddenOutputs: null,
        // Translated at render so the fallback follows the UI language without reparsing.
        error: error instanceof Error ? error.message : null
      }
    }
  }, [content])
  const [editing, setEditing] = useState(() =>
    retainedIpynbEditingCell(parsed.notebook, scrollCacheKey)
  )
  const editCell = useCallback(
    (key: string | null): void => setEditing(key === null ? null : { key }),
    []
  )
  const cellViewStateRef = useRef<editor.ICodeEditorViewState | null>(null)
  const followEditedCell = useCallback((earlier: ParsedIpynb, latest: ParsedIpynb): void => {
    const viewState = cellViewStateRef.current
    setEditing((current) => followIpynbEditingCell(current, earlier, latest, viewState))
  }, [])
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
    onContentChange,
    onDirtyStateHint,
    onEditCell: editCell,
    onReplacedOutside: followEditedCell
  })
  const { cellEditorRef, rememberCellOnFocusLeave } = useIpynbEditingCellRetention({
    editing,
    notebook: parsed.notebook,
    sourceDrafts,
    cacheKey: scrollCacheKey
  })
  const execution = useIpynbCellExecution({
    fileId,
    notebook: parsed.notebook,
    filePath,
    worktreeId,
    executionHost,
    rootPath,
    flushSourceDrafts,
    applyContent
  })
  useIpynbScrollRestoration(rootRef, scrollCacheKey, parsed.notebook !== null)
  useIpynbLineReveal(rootRef, parsed.notebook, reveal, { fileId, worktreeId, viewStateId })
  useViewerPendingFocus(
    parsed.notebook ? { file: { id: fileId, worktreeId }, viewStateId } : null,
    rootRef
  )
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
    const section = event.currentTarget
    const nextPreview = event.shiftKey
      ? section.nextElementSibling?.querySelector<HTMLElement>('[tabindex="0"]')
      : null
    if (nextPreview) {
      // Focusing the next cell's preview also ends editing here, so repeated presses walk the notebook.
      nextPreview.focus()
      return
    }
    const cell = parsed.notebook?.cells[index]
    if (cell?.kind === 'markdown' && editing?.key === getIpynbCellKey(cell, index)) {
      // The preview must exist before it can take focus.
      flushSync(() => setEditing(null))
      section.querySelector<HTMLElement>('[tabindex="0"]')?.focus({ preventScroll: true })
    }
  }

  if (parsed.error || !parsed.notebook) {
    return (
      <div className="flex h-full items-center justify-center bg-editor-surface p-6 text-sm text-muted-foreground">
        <div className="flex max-w-md items-start gap-3 rounded-md border border-border bg-background p-4">
          <AlertCircle className="mt-0.5 size-4 text-destructive" />
          <div>
            <div className="font-medium text-foreground">
              {t('auto.components.editor.IpynbViewer.c1601b23b2', 'Unable to render notebook')}
            </div>
            <div className="mt-1">
              {parsed.error ??
                t('auto.components.editor.IpynbViewer.invalidNotebook', 'Invalid notebook')}
            </div>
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
      tabIndex={-1}
      className="h-full min-h-0 overflow-auto outline-none bg-editor-surface scrollbar-editor"
      style={{ fontSize }}
      onKeyDownCapture={handleNotebookKeyDownCapture}
      onBlur={(event) => {
        rememberCellOnFocusLeave(event)
        flushOnFocusLeave(event)
      }}
    >
      <IpynbHeader
        filePath={filePath}
        rootPath={rootPath}
        notebook={notebook}
        canRun={canRun}
        onRunAll={() => execution.runAll(notebook.cells.length)}
        onClearOutputs={execution.clearAllOutputs}
        onSave={() => void saveNotebook()}
      />
      <MarkdownPreviewImageContext value={imageContext}>
        <div data-ipynb-cells className="mx-auto flex max-w-[980px] flex-col gap-2 py-5 pr-5 pl-2">
          {notebook.cells.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-3 rounded-md border border-border bg-background p-8 text-sm text-muted-foreground">
              <span>{t('auto.components.editor.IpynbViewer.d6f37a640b', 'Empty notebook')}</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => insertCell(0, 'code')}
              >
                {t('auto.components.editor.IpynbViewer.addCodeCell', 'Add code cell')}
              </Button>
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
                        filePath={execution.kernelPath}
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
                      editing={editing?.key === cellKey ? editing : null}
                      editorRef={cellEditorRef}
                      viewStateRef={cellViewStateRef}
                      onActivate={() => setEditing({ key: cellKey })}
                      onDeactivate={() =>
                        setEditing((current) => (current?.key === cellKey ? null : current))
                      }
                      onChange={(nextSource) => updateCellSource(index, nextSource)}
                    />
                    <IpynbCellRunOutputs
                      filePath={execution.kernelPath}
                      cellKey={cellKey}
                      cell={cell}
                      outputsHidden={parsed.hiddenOutputs?.has(cell) === true}
                    />
                  </div>
                  <IpynbCellToolbar
                    kind={cell.kind}
                    canEdit={cell.editable}
                    canDelete={cell.deletable}
                    index={index}
                    canMoveDown={index < notebook.cells.length - 1}
                    onKindChange={updateCellKind}
                    onInsert={insertCell}
                    onMove={moveCell}
                    onDelete={deleteCell}
                  />
                </section>
              )
            })
          )}
        </div>
      </MarkdownPreviewImageContext>
      <IpynbRunConfirmation
        open={execution.pendingRun !== null}
        onCancel={execution.cancelPendingRun}
        onConfirm={execution.confirmPendingRun}
      />
    </div>
  )
}
