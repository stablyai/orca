import { useEffect } from 'react'
import type * as m from 'monaco-editor'
import { firstOpenFileById } from '@/store/slices/editor/tabs/workspace-editor-files'
import { useAppStore } from '@/store/index'
import { getRuntimeTargetForFileOwner } from '@/lib/files/access/file-owner-runtime-target'
import { getConnectionIdFromState } from '@/lib/workspace/ownership/connection-owner-resolution'
import { javaPathKey } from '../../../../../shared/java-path'
import { attach } from './java-model'

const bindings = new WeakMap<m.editor.ITextModel, { count: number; dispose: () => void }>()
export function useJava(
  editor: m.editor.IStandaloneCodeEditor | null,
  fileId: string,
  file: string,
  language: string,
  readOnly: boolean
) {
  useEffect(() => {
    if (!editor || readOnly || language !== 'java' || !window.api?.app?.java) {
      return
    }
    const state = useAppStore.getState()
    const tab = firstOpenFileById(state.openFiles, fileId)
    if (
      !tab ||
      javaPathKey(tab.filePath) !== javaPathKey(file) ||
      getRuntimeTargetForFileOwner(state, tab.worktreeId, tab.runtimeEnvironmentId)?.kind !==
        'local' ||
      getConnectionIdFromState(state, tab.worktreeId) !== null
    ) {
      return
    }
    function bind(model: m.editor.ITextModel | null) {
      if (!model || javaPathKey(model.uri.path) !== javaPathKey(file)) {
        return
      }
      const b = bindings.get(model) ?? { count: 0, dispose: attach(model, file) }
      b.count++
      bindings.set(model, b)
      return () => {
        if (--b.count === 0) {
          bindings.delete(model)
          b.dispose()
        }
      }
    }
    let release = bind(editor.getModel())
    const sub = editor.onDidChangeModel(() => {
      release?.()
      release = bind(editor.getModel())
    })
    return () => {
      sub.dispose()
      release?.()
    }
  }, [editor, fileId, file, language, readOnly])
}
