import { useEffect } from 'react'

const viewCounts = new Map<string, number>()

/** Whether a view shows this file's cells, not its raw text, its changes or a plugin's editor. */
export function showsNotebookCells(fileId: string): boolean {
  return viewCounts.has(fileId)
}

/** Split panes can show one file twice, so views are counted. */
export function useShownNotebookCells(fileId: string): void {
  useEffect(() => {
    viewCounts.set(fileId, (viewCounts.get(fileId) ?? 0) + 1)
    return () => {
      const left = (viewCounts.get(fileId) ?? 1) - 1
      if (left > 0) {
        viewCounts.set(fileId, left)
      } else {
        viewCounts.delete(fileId)
      }
    }
  }, [fileId])
}
