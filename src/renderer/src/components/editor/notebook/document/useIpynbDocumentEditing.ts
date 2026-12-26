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
  findIpynbCellIndex,
  insertIpynbCell,
  moveIpynbCell,
  restoreIpynbCell,
  updateIpynbCellKind,
  updateIpynbCellSources,
  type DeletedIpynbCell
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
  const deletedCellsRef = useRef<DeletedIpynbCell[]>([])
  const focusBeforeDeleteRef = useRef<Element | null>(null)
  useLayoutEffect(() => {
    // Why: text from outside can still hold a deleted cell that has no id to recognize it by.
    if (content !== contentRef.current) {
      deletedCellsRef.current = deletedCellsRef.current.filter(({ id }) => id !== null)
    }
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
    (
      getNextContent: (latest: ParsedIpynb, changedSinceRequest: boolean) => string | null
    ): void => {
      const text = flushSourceDrafts()
      onDeactivateEditor()
      requestStructuralFrame(structuralFrameIdsRef, () => {
        // Why: read in the frame, or this edit would overwrite an earlier one in the same frame.
        const latest = latestNotebook()
        const nextContent = latest && getNextContent(latest, latest.sourceText !== text)
        if (nextContent !== null) {
          applyContent(nextContent)
        }
      })
    },
    [applyContent, flushSourceDrafts, latestNotebook, onDeactivateEditor]
  )
  const applyCellChange = (
    index: number,
    getNextContent: (latest: ParsedIpynb, index: number) => string
  ): void => {
    const rendered = notebookRef.current
    applyStructuralChange((latest, changedSinceRequest) => {
      const latestIndex =
        changedSinceRequest && rendered ? findIpynbCellIndex(rendered, index, latest) : index
      return latestIndex === null ? null : getNextContent(latest, latestIndex)
    })
  }

  const updateCellKind = (index: number, kind: IpynbCellKind): void => {
    applyCellChange(index, (latest, at) => updateIpynbCellKind(latest, at, kind))
  }
  const insertCell = (index: number, kind: IpynbCellKind): void => {
    applyCellChange(index, (latest, at) => insertIpynbCell(latest, at, kind))
  }
  const moveCell = (index: number, direction: -1 | 1): void => {
    applyCellChange(index, (latest, at) => moveIpynbCell(latest, at, direction))
  }
  const restoreCell = useCallback(
    (cell: DeletedIpynbCell): void =>
      applyStructuralChange((latest) => restoreIpynbCell(latest, cell)),
    [applyStructuralChange]
  )
  const rememberDeletedCell = useIpynbDeletedCellUndo(rootRef, deletedCellsRef, restoreCell)
  const deleteCell = (index: number): void => {
    applyCellChange(index, (latest, at) => {
      focusBeforeDeleteRef.current = document.activeElement
      return deleteIpynbCell(latest, at, rememberDeletedCell)
    })
  }
  useLayoutEffect(() => {
    const focused = focusBeforeDeleteRef.current
    focusBeforeDeleteRef.current = null
    // Keeps Ctrl/Cmd+Z in this notebook once the pressed button is gone with its cell.
    if (focused && !focused.isConnected && document.activeElement === document.body) {
      rootRef.current?.focus({ preventScroll: true })
    }
  }, [notebook])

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
