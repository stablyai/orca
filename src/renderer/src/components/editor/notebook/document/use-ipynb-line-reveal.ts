import { useEffect, type RefObject } from 'react'
import type { ParsedIpynb } from '@/lib/editor/notebook/ipynb-parse'
import { appStoreActions } from '@/store/actions'
import type { PendingEditorReveal } from '@/store/slices/editor/types/pending-editor-reveal'
import { useEditorAutoFocusOwnerRef } from '../../commands/editor-command-owner-context'
import { locateDiskMatch } from '../../monaco/monaco-reveal-range'
import { resolveMountedEditorAutoFocus } from '../../monaco/monaco-view-state-persistence'
import { findIpynbCellAtOffset } from './ipynb-json-edit'

/** Shows the cell that holds the opened line; search and links count lines in the notebook's JSON. */
export function useIpynbLineReveal(
  rootRef: RefObject<HTMLDivElement | null>,
  notebook: ParsedIpynb | null,
  reveal: PendingEditorReveal | null,
  { fileId, worktreeId, viewStateId }: { fileId: string; worktreeId: string; viewStateId: string }
): void {
  const autoFocusOwnerRef = useEditorAutoFocusOwnerRef()
  useEffect(() => {
    if (!notebook || !reveal || reveal.canApply?.() === false) {
      return
    }
    const canFocus = resolveMountedEditorAutoFocus({
      fileId,
      worktreeId,
      viewStateId,
      suppressedBySiblingReveal: false,
      autoFocusOwnerRef
    })
    const lines = notebook.sourceText.split('\n')
    const { line, column } = reveal.diskMatch
      ? locateDiskMatch(
          lines.map((text) => text.replace(/\r$/, '')),
          reveal,
          reveal.diskMatch
        )
      : reveal
    const lineStart = lines.slice(0, line - 1).reduce((sum, { length }) => sum + length + 1, 0)
    const index = findIpynbCellAtOffset(notebook, lineStart + column - 1)
    const cell = rootRef.current?.querySelector('[data-ipynb-cells]')?.children[index]
    const source = cell?.querySelector<HTMLElement>('[tabindex="0"]')
    ;(source ?? cell)?.scrollIntoView({ block: 'center' })
    if (canFocus()) {
      source?.focus({ preventScroll: true })
    }
    reveal.onApplied?.()
    appStoreActions.setPendingEditorReveal(null)
  }, [rootRef, notebook, reveal, fileId, worktreeId, viewStateId, autoFocusOwnerRef])
}
