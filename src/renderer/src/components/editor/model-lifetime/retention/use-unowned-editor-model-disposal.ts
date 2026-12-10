import { useEffect } from 'react'
import { editorModelRegistry } from '@/lib/editor/monaco/editor-model-registry'
import { disposeUnattachedMonacoModelPaths } from '../../diff/monaco-view/diff-monaco-model-disposal'

/** Why: a view with no open tab, such as a conflict review's inline file, has no tab close to
 *  dispose the model its editor keeps, so its unmount does. */
export function useUnownedEditorModelDisposal(modelUri: string, unowned: boolean): void {
  useEffect(() => {
    if (!unowned) {
      return
    }
    return () => {
      // Deferred: the editor detaches after this cleanup, and a remount on the same URI attaches first.
      setTimeout(() => {
        const registry = editorModelRegistry.get()
        if (registry) {
          disposeUnattachedMonacoModelPaths(registry, [modelUri])
        }
      }, 0)
    }
  }, [modelUri, unowned])
}
