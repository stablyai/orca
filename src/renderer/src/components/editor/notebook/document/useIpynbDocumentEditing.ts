import type { EditorDiscardGeneration } from '../../save/flush/editor-discard-epoch'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MutableRefObject
} from 'react'
import { registerPendingEditorFlush } from '@/store/slices/editor/buffers/editor-pending-flush'
import {
  focusLeftView,
  notifyStaleViewEditRejected,
  captureViewEditGeneration
} from '../../save/flush/editor-stale-view-edit'
import {
  deleteIpynbCell,
  insertIpynbCell,
  moveIpynbCell,
  restoreIpynbCell,
  updateIpynbCellKind,
  updateIpynbCellSources,
  type DeletedIpynbCell,
  type NotebookSource
} from './ipynb-cell-mutations'
import { useIpynbDeletedCellUndo } from './useIpynbDeletedCellUndo'
import { parseIpynb, type IpynbCellKind, type ParsedIpynb } from '@/lib/editor/notebook/ipynb-parse'
import {
  getIpynbCellKey,
  rebaseIpynbSourceDrafts,
  type IpynbSourceDraftBase
} from './ipynb-source-drafts'

const NOTEBOOK_SOURCE_COMMIT_DELAY_MS = 400

export function hasIpynbSourceDraft(drafts: Record<string, string>, key: string): boolean {
  return Object.hasOwn(drafts, key)
}

function cancelStructuralFrames(frameIds: MutableRefObject<number[]>): void {
  for (const frameId of frameIds.current) {
    cancelAnimationFrame(frameId)
  }
  frameIds.current = []
}

function requestStructuralFrame(
  frameIds: MutableRefObject<number[]>,
  callback: FrameRequestCallback
): void {
  let completed = false
  let frameId: number | undefined
  frameId = requestAnimationFrame((timestamp) => {
    completed = true
    if (frameId !== undefined) {
      frameIds.current = frameIds.current.filter((pendingFrameId) => pendingFrameId !== frameId)
    }
    callback(timestamp)
  })
  if (!completed) {
    frameIds.current.push(frameId)
  }
}

type UseIpynbDocumentEditingArgs = {
  content: string
  fileId: string
  notebook: ParsedIpynb | null
  onContentChange: (content: string) => void
  onDirtyStateHint: (dirty: boolean) => void
  onDeactivateEditor: () => void
}

export function useIpynbDocumentEditing({
  content,
  fileId,
  notebook,
  onContentChange,
  onDirtyStateHint,
  onDeactivateEditor
}: UseIpynbDocumentEditingArgs) {
  const rootRef = useRef<HTMLDivElement>(null)
  const [sourceDrafts, setSourceDrafts] = useState<Record<string, string>>({})
  const sourceDraftsRef = useRef(sourceDrafts)
  const contentRef = useRef(content)
  const notebookRef = useRef(notebook)
  const onContentChangeRef = useRef(onContentChange)
  const onDirtyStateHintRef = useRef(onDirtyStateHint)
  const sourceCommitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Why: each drafted cell's source when typing began; a draft onto a cell changed elsewhere is refused.
  const draftBasesRef = useRef<Record<string, IpynbSourceDraftBase>>({})
  const draftGenerationRef = useRef<EditorDiscardGeneration | null>(null)
  const structuralFrameIdsRef = useRef<number[]>([])
  useLayoutEffect(() => {
    contentRef.current = content
    notebookRef.current = notebook
    onContentChangeRef.current = onContentChange
    onDirtyStateHintRef.current = onDirtyStateHint
  }, [content, notebook, onContentChange, onDirtyStateHint])

  const latestNotebook = useCallback((): ParsedIpynb | null => {
    if (notebookRef.current?.sourceText === contentRef.current) {
      return notebookRef.current
    }
    try {
      return parseIpynb(contentRef.current)
    } catch {
      return null
    }
  }, [])

  const flushSourceDrafts = useCallback((): string => {
    const hadTimer = sourceCommitTimerRef.current !== null
    if (sourceCommitTimerRef.current !== null) {
      clearTimeout(sourceCommitTimerRef.current)
      sourceCommitTimerRef.current = null
    }
    const drafts = sourceDraftsRef.current
    if (Object.keys(drafts).length === 0) {
      draftBasesRef.current = {}
      return contentRef.current
    }
    const latest = latestNotebook()
    const cells = latest?.cells ?? []
    const discarded = draftGenerationRef.current?.discarded === true
    const rebase = discarded
      ? { updates: [], dropped: Object.keys(drafts), lostTyping: false }
      : rebaseIpynbSourceDrafts(cells, drafts, draftBasesRef.current)
    const nextBases = { ...draftBasesRef.current }
    for (const { key, source } of rebase.updates) {
      nextBases[key] = { source, cellKinds: cells.map((cell) => cell.kind) }
    }
    if (rebase.dropped.length > 0) {
      const nextDrafts = { ...drafts }
      for (const key of rebase.dropped) {
        delete nextDrafts[key]
        delete nextBases[key]
      }
      sourceDraftsRef.current = nextDrafts
      setSourceDrafts(nextDrafts)
      if (rebase.lostTyping) {
        notifyStaleViewEditRejected(draftGenerationRef.current)
      }
    }
    draftBasesRef.current = nextBases
    const nextContent = updateIpynbCellSources(
      latest ?? contentRef.current,
      rebase.updates.filter(({ index, source }) => source !== cells[index]?.source)
    )
    // Why: unchanged text is republished only to recompute dirty after this view's own typing.
    if (hadTimer || rebase.dropped.length > 0 || nextContent !== contentRef.current) {
      contentRef.current = nextContent
      onContentChangeRef.current(nextContent)
    }
    return nextContent
  }, [latestNotebook])

  const queueSourceDraftCommit = useCallback((): void => {
    if (sourceCommitTimerRef.current !== null) {
      clearTimeout(sourceCommitTimerRef.current)
    }
    sourceCommitTimerRef.current = setTimeout(() => {
      void flushSourceDrafts()
    }, NOTEBOOK_SOURCE_COMMIT_DELAY_MS)
  }, [flushSourceDrafts])

  useEffect(
    () => registerPendingEditorFlush(fileId, flushSourceDrafts),
    [fileId, flushSourceDrafts]
  )

  useEffect(() => {
    if (!notebook || Object.keys(sourceDraftsRef.current).length === 0) {
      return
    }
    const nextDrafts = { ...sourceDraftsRef.current }
    let changed = false
    for (const [index, cell] of notebook.cells.entries()) {
      const key = getIpynbCellKey(cell, index)
      if (hasIpynbSourceDraft(nextDrafts, key) && nextDrafts[key] === cell.source) {
        delete nextDrafts[key]
        changed = true
      }
    }
    if (changed) {
      sourceDraftsRef.current = nextDrafts
      setSourceDrafts(nextDrafts)
      draftBasesRef.current = Object.fromEntries(
        Object.entries(draftBasesRef.current).filter(([key]) =>
          hasIpynbSourceDraft(nextDrafts, key)
        )
      )
      if (Object.keys(nextDrafts).length === 0 && sourceCommitTimerRef.current !== null) {
        clearTimeout(sourceCommitTimerRef.current)
        sourceCommitTimerRef.current = null
        onContentChangeRef.current(contentRef.current)
      }
    }
  }, [notebook])

  const setRootRef = useCallback(
    (node: HTMLDivElement | null): void => {
      rootRef.current = node
      if (node !== null) {
        return
      }
      void flushSourceDrafts()
      cancelStructuralFrames(structuralFrameIdsRef)
    },
    [flushSourceDrafts]
  )

  const flushOnFocusLeave = useCallback(
    (event: { currentTarget: Element; relatedTarget: EventTarget | null }): void => {
      if (sourceCommitTimerRef.current !== null && focusLeftView(event)) {
        void flushSourceDrafts()
      }
    },
    [flushSourceDrafts]
  )

  const applyContent = useCallback((nextContent: string): void => {
    contentRef.current = nextContent
    onContentChangeRef.current(nextContent)
  }, [])

  const updateCellSource = useCallback(
    (index: number, source: string): void => {
      const cell = notebookRef.current?.cells[index]
      if (!cell) {
        return
      }
      const key = getIpynbCellKey(cell, index)
      if (sourceCommitTimerRef.current === null) {
        draftGenerationRef.current = captureViewEditGeneration(fileId)
      }
      if (!Object.hasOwn(draftBasesRef.current, key)) {
        draftBasesRef.current = {
          ...draftBasesRef.current,
          [key]: {
            source: cell.source,
            cellKinds: notebookRef.current?.cells.map((candidate) => candidate.kind) ?? []
          }
        }
      }
      const nextDrafts = { ...sourceDraftsRef.current, [key]: source }
      sourceDraftsRef.current = nextDrafts
      setSourceDrafts(nextDrafts)
      onDirtyStateHintRef.current(true)
      queueSourceDraftCommit()
    },
    [fileId, queueSourceDraftCommit]
  )

  const applyStructuralChange = useCallback(
    (getNextContent: (latestContent: NotebookSource) => string): void => {
      const text = flushSourceDrafts()
      const latestContent = notebookRef.current?.sourceText === text ? notebookRef.current : text
      onDeactivateEditor()
      requestStructuralFrame(structuralFrameIdsRef, () => {
        applyContent(getNextContent(latestContent))
      })
    },
    [applyContent, flushSourceDrafts, onDeactivateEditor]
  )

  const updateCellKind = (index: number, kind: IpynbCellKind): void => {
    applyStructuralChange((latestContent) => updateIpynbCellKind(latestContent, index, kind))
  }
  const insertCell = (index: number, kind: IpynbCellKind): void => {
    applyStructuralChange((latestContent) => insertIpynbCell(latestContent, index, kind))
  }
  const moveCell = (index: number, direction: -1 | 1): void => {
    applyStructuralChange((latestContent) => moveIpynbCell(latestContent, index, direction))
  }
  const restoreCell = useCallback(
    (cell: DeletedIpynbCell): void => {
      // Why: read in the frame, or a second undo before it would overwrite the first restored cell.
      applyStructuralChange(() => restoreIpynbCell(latestNotebook() ?? contentRef.current, cell))
    },
    [applyStructuralChange, latestNotebook]
  )
  const rememberDeletedCell = useIpynbDeletedCellUndo(rootRef, restoreCell)
  const deleteCell = (index: number): void => {
    applyStructuralChange((latestContent) =>
      deleteIpynbCell(latestContent, index, rememberDeletedCell)
    )
  }

  return {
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
  }
}
