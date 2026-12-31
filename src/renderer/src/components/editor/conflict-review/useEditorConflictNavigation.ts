import { useCallback, useState } from 'react'
import type { IPosition } from 'monaco-editor'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { getNextConflictNavigationIndex } from './ConflictComponents'
import {
  findGitConflictBlocks,
  getGitConflictMarkerLineLength
} from '../monaco/monaco-conflict-decorations'
import { appStoreActions } from '@/store/actions'

export type EditorConflictNavigation = {
  currentIndex: number | null
  total: number
  onJump: (direction: 'previous' | 'next', cursor?: IPosition | null) => void
}

function findConflictIndexFromCursor(
  blocks: ReturnType<typeof findGitConflictBlocks>,
  direction: 'previous' | 'next',
  cursor: IPosition
): number {
  if (direction === 'previous') {
    const index = blocks.findLastIndex((block) => block.endLine < cursor.lineNumber)
    return index === -1 ? blocks.length - 1 : index
  }
  // Why: a jump leaves the cursor at the end of the marker line; at its start, the conflict is still ahead.
  const fromLine = cursor.column === 1 ? cursor.lineNumber : cursor.lineNumber + 1
  const index = blocks.findIndex((block) => block.startLine >= fromLine)
  return index === -1 ? 0 : index
}

export function useEditorConflictNavigation(): (
  file: OpenFile,
  content: string,
  viewStateId: string
) => EditorConflictNavigation | undefined {
  const setPendingEditorReveal = appStoreActions.setPendingEditorReveal
  const [navigationIndexByFile, setNavigationIndexByFile] = useState<Record<string, number>>({})

  return useCallback(
    (file: OpenFile, content: string, viewStateId: string) => {
      const blocks = findGitConflictBlocks(content)
      if (blocks.length === 0) {
        return undefined
      }

      const lastIndex = navigationIndexByFile[file.id]
      const currentIndex = lastIndex === undefined ? null : Math.min(lastIndex, blocks.length - 1)
      return {
        currentIndex,
        total: blocks.length,
        onJump: (direction: 'previous' | 'next', cursor?: IPosition | null) => {
          // Why: resolving a conflict renumbers the ones after it, so an editable file goes by its cursor.
          const nextIndex = cursor
            ? findConflictIndexFromCursor(blocks, direction, cursor)
            : getNextConflictNavigationIndex({ currentIndex, direction, total: blocks.length })
          if (nextIndex === null) {
            return
          }
          const line = blocks[nextIndex].startLine
          const markerLineLength = getGitConflictMarkerLineLength(content, line)
          setNavigationIndexByFile((previous) => ({ ...previous, [file.id]: nextIndex }))
          // Why: clear first so a repeated same-location reveal still changes the prop and re-runs the editor's reveal effect.
          setPendingEditorReveal(null)
          queueMicrotask(() => {
            setPendingEditorReveal({
              filePath: file.filePath,
              fileId: file.id,
              viewStateId,
              line,
              column: 1,
              matchLength: markerLineLength
            })
          })
        }
      }
    },
    [navigationIndexByFile, setPendingEditorReveal]
  )
}
