import { useCallback, useEffect } from 'react'
import { monaco } from '@/lib/editor/monaco/monaco-setup'
import { disposeUnattachedMonacoModelPaths } from '../monaco-view/diff-monaco-model-disposal'

// Dispose a path's models on unmount, collapse or content refresh so remounts cannot leak detached models.
export function useDiffSectionModelLifecycle(params: {
  modelPathBase: string
  collapsed: boolean
}): {
  disposeDiffModels: () => void
} {
  const disposeDiffModels = useCallback(() => {
    window.setTimeout(() => {
      disposeUnattachedMonacoModelPaths(monaco, [
        `${params.modelPathBase}:original`,
        `${params.modelPathBase}:modified`
      ])
    }, 0)
  }, [params.modelPathBase])

  // The previous path's cleanup runs when a refresh changes modelPathBase, even if its editor never reached onMount.
  useEffect(() => disposeDiffModels, [disposeDiffModels])

  useEffect(() => {
    if (params.collapsed) {
      disposeDiffModels()
    }
  }, [disposeDiffModels, params.collapsed])

  return { disposeDiffModels }
}
