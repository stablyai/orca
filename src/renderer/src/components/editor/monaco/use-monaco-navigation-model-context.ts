import { useEffect } from 'react'
import type { editor } from 'monaco-editor'
import { registerNavigationModelContext } from '@/lib/editor/navigation/monaco-code-navigation'

/** Keeps Monaco go-to-definition / navigation context bound to the mounted editor's active model. */
export function useMonacoNavigationModelContext(params: {
  mountedEditor: editor.IStandaloneCodeEditor | null
  modelUri: string
  worktreeId: string | undefined
  filePath: string
  relativePath: string
}): void {
  const { mountedEditor, modelUri, worktreeId, filePath, relativePath } = params
  useEffect(() => {
    if (!mountedEditor || !worktreeId) {
      return
    }
    const registerCurrent = (): (() => void) => {
      const model = mountedEditor.getModel()
      return model
        ? registerNavigationModelContext(model.uri.toString(), {
            worktreeId,
            filePath,
            relativePath
          })
        : () => {}
    }
    let unregister = registerCurrent()
    const modelSub = mountedEditor.onDidChangeModel(() => {
      unregister()
      unregister = registerCurrent()
    })
    return () => {
      modelSub.dispose()
      unregister()
    }
  }, [mountedEditor, modelUri, worktreeId, filePath, relativePath])
}
