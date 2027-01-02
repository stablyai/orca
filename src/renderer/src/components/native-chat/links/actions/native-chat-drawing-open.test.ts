import { afterEach, expect, it } from 'vitest'
import { makeOpenFile } from '@/store/slices/editor/types/open-file.test-fixture'
import { useAppStore } from '@/store'
import {
  resolveCustomEditorChoice,
  useCustomEditorViewStore,
  type ActivePluginCustomEditor
} from '@/store/plugins/file-editors/plugin-custom-editors'
import { nativeChatFileOpenDeps } from './native-chat-link-target-actions'

const drawing: ActivePluginCustomEditor = {
  id: 'drawing',
  title: 'Drawing',
  extensions: ['.excalidraw'],
  filenames: [],
  priority: 'default',
  key: 'draw.drawing',
  pluginKey: 'draw',
  pluginName: 'Draw'
}

const initialState = useAppStore.getState()
afterEach(() => {
  useAppStore.setState(initialState)
  useCustomEditorViewStore.setState({ choices: {} })
})

it('reopens a chat drawing in the default editor only once its source draft is gone', () => {
  const context = { worktreeId: 'wt-1', worktreePath: '/repo', runtimeEnvironmentId: null }
  const file = makeOpenFile({
    id: 'drawing-1',
    worktreeId: context.worktreeId,
    filePath: '/repo/map.excalidraw',
    relativePath: 'map.excalidraw'
  })
  const target = { absolutePath: file.filePath, line: null, column: null }
  const { onEditorShown } = nativeChatFileOpenDeps(target, context)
  const editor = () =>
    resolveCustomEditorChoice([drawing], useCustomEditorViewStore.getState().choices[file.id])
  useAppStore.setState({ openFiles: [file], editorDrafts: { [file.id]: '' } })
  useCustomEditorViewStore.getState().setChoice(file.id, 'source')
  onEditorShown?.(file.id)
  expect(editor()).toBeNull()

  useAppStore.setState({ editorDrafts: {} })
  onEditorShown?.(file.id)
  expect(editor()).toEqual(drawing)
})
