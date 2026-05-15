import { useEffect } from 'react'
import type { editor } from 'monaco-editor'
import { useAppStore } from '@/store/index'
import { monaco } from '@/lib/editor/monaco/monaco-setup'
import { registerMonacoLspDocument, updateMonacoLspDocumentContent } from '@/lib/monaco-lsp'
import { findWorktreeById } from '@/store/github/refresh/worktree-refresh'
import { isRemoteExecutionHostId } from '../../../../../shared/execution-host/execution-host'

// Language servers execute project code, so only the visible workspace on this machine may start one.
function useLocalLspWorktreePath(fileId: string, worktreeId: string | undefined): string | null {
  return useAppStore((state) => {
    if (!worktreeId || state.activeWorktreeId !== worktreeId) {
      return null
    }
    if (state.openFiles?.find((entry) => entry.id === fileId)?.runtimeEnvironmentId) {
      return null
    }
    const worktree = findWorktreeById(state, worktreeId)
    const repo = worktree ? state.repos?.find((entry) => entry.id === worktree.repoId) : undefined
    if (!worktree || !repo || repo.connectionId || isRemoteExecutionHostId(repo.executionHostId)) {
      return null
    }
    return worktree.path
  })
}

export function useMonacoLspDocument({
  mountedEditor,
  fileId,
  filePath,
  worktreeId,
  language,
  passiveMirror
}: {
  mountedEditor: editor.IStandaloneCodeEditor | null
  fileId: string
  filePath: string
  worktreeId: string | undefined
  language: string
  passiveMirror: boolean
}): void {
  const worktreePath = useLocalLspWorktreePath(fileId, worktreeId)
  useEffect(() => {
    const model = mountedEditor?.getModel()
    if (!model || !worktreeId || !worktreePath || passiveMirror) {
      return
    }
    const modelUri = model.uri.toString()
    const unregister = registerMonacoLspDocument(monaco, {
      modelUri,
      worktreeId,
      worktreePath,
      filePath,
      languageId: language,
      content: model.getValue()
    })
    const contentChanges = model.onDidChangeContent(() =>
      updateMonacoLspDocumentContent(modelUri, model.getValue())
    )
    return () => {
      contentChanges.dispose()
      unregister()
    }
  }, [mountedEditor, filePath, worktreeId, worktreePath, language, passiveMirror])
}
