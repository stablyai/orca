// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { stubCanvasMeasureText } from '@/test-support/monaco/canvas-measure-text-stub'
import { useEditorContentChangeHandler } from './use-editor-content-change-handler'
import { useMonacoContentSyncBridge } from './use-monaco-content-sync-bridge'

const FILE: OpenFile = {
  id: 'a',
  filePath: '/repo/a.txt',
  relativePath: 'a.txt',
  worktreeId: 'wt-1',
  language: 'plaintext',
  isDirty: false,
  mode: 'edit'
}
const models: monaco.editor.ITextModel[] = []
const editors: monaco.editor.IStandaloneCodeEditor[] = []

beforeEach(() => {
  stubCanvasMeasureText()
  useAppStore.setState({ openFiles: [FILE], editorDrafts: {} })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  editors.splice(0).forEach((editorInstance) => editorInstance.dispose())
  models.splice(0).forEach((model) => model.dispose())
})

/** A tab on a file loaded as `disk`, wired to the real bridge, change handler and store. */
function openTab(disk: string) {
  const model = monaco.editor.createModel(disk, 'plaintext')
  models.push(model)
  const editorInstance = monaco.editor.create(document.createElement('div'), { model })
  editors.push(editorInstance)
  const changeHandler = renderHook(() =>
    useEditorContentChangeHandler({
      fileContents: { [FILE.id]: { content: disk, isBinary: false } },
      diffContents: {}
    })
  )
  const bridge = renderHook(
    ({ content }: { content: string }) =>
      useMonacoContentSyncBridge({
        editorRef: { current: editorInstance },
        mountedEditor: editorInstance,
        content,
        contentRef: { current: content },
        contentSyncModeRef: { current: 'undoable' },
        modelKey: model.uri.toString(),
        fileId: FILE.id,
        onContentChange: (value) => changeHandler.result.current(FILE, value)
      }),
    { initialProps: { content: disk } }
  )
  return { model, show: (content: string) => act(() => bridge.rerender({ content })) }
}

it('a clean tab reloaded with LF over its CRLF file holds LF and stays clean', () => {
  const tab = openTab('one\r\ntwo\r\n')

  tab.show('one\nTWO\n')

  expect(tab.model.getValue()).toBe('one\nTWO\n')
  expect(useAppStore.getState().openFiles[0].isDirty).toBe(false)
  expect(useAppStore.getState().editorDrafts[FILE.id]).toBeUndefined()
})

it('a clean tab takes a dos2unix rewrite that changed only the ending', () => {
  const tab = openTab('one\r\ntwo\r\n')

  tab.show('one\ntwo\n')

  expect([tab.model.getEOL(), tab.model.getValue()]).toEqual(['\n', 'one\ntwo\n'])
  expect(useAppStore.getState().openFiles[0].isDirty).toBe(false)
  expect(useAppStore.getState().editorDrafts[FILE.id]).toBeUndefined()
})

it('a tab with an unsaved draft keeps its own ending', () => {
  const tab = openTab('one\r\ntwo\r\n')
  useAppStore.getState().setEditorDraft(FILE.id, 'one\nTWO\n')
  useAppStore.getState().markFileDirty(FILE.id, true)

  tab.show('one\nTWO\n')

  expect(tab.model.getValue()).toBe('one\r\nTWO\r\n')
})
