// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store/index'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { DiffContent, FileContent } from '../../loading/editor-panel-content-types'
import { withDiffDiskText, withKeptEditorText } from './editor-buffer-adapter'
import { useEditorContentChangeHandler } from './use-editor-content-change-handler'

const models: monaco.editor.ITextModel[] = []

function loadModel(disk: string, eol?: monaco.editor.EndOfLineSequence): monaco.editor.ITextModel {
  const model = monaco.editor.createModel(disk, 'plaintext')
  if (eol !== undefined) {
    model.setEOL(eol)
  }
  models.push(model)
  return model
}

function mountHandler(
  file: OpenFile,
  baseline: {
    fileContents?: Record<string, FileContent>
    diffContents?: Record<string, DiffContent>
  }
): (content: string) => void {
  useAppStore.setState({ openFiles: [file], editorDrafts: {} })
  const { result } = renderHook(() =>
    useEditorContentChangeHandler({
      fileContents: baseline.fileContents ?? {},
      diffContents: baseline.diffContents ?? {}
    })
  )
  return (content) => result.current(file, content)
}

function editTab(language = 'plaintext', mode: OpenFile['mode'] = 'edit'): OpenFile {
  return {
    id: 'a',
    filePath: '/repo/a.txt',
    relativePath: 'a.txt',
    worktreeId: 'wt-1',
    language,
    isDirty: false,
    mode
  }
}

const tabState = () => ({
  dirty: useAppStore.getState().openFiles[0]?.isDirty,
  draft: useAppStore.getState().editorDrafts.a
})

/** Types "x" at the end and undoes it, reporting both texts to the handler like the editor does. */
function typeAndUndo(change: (content: string) => void, model: monaco.editor.ITextModel) {
  const end = model.getFullModelRange().collapseToEnd()
  model.pushEditOperations([], [{ range: end, text: 'x' }], () => null)
  change(model.getValue())
  const typed = tabState()
  model.undo()
  change(model.getValue())
  return { typed, undone: tabState() }
}

describe('useEditorContentChangeHandler line endings', () => {
  beforeEach(() => {
    useAppStore.setState({ openFiles: [], editorDrafts: {} })
  })
  afterEach(() => {
    cleanup()
    for (const model of models.splice(0)) {
      model.dispose()
    }
  })

  it.each([
    ['CRLF majority', 'alpha\r\nbeta\ngamma\r\ndelta\r\n'],
    ['LF majority with a lone CR', 'alpha\nbeta\r\ngamma\rdelta\n'],
    ['LF with lone CRs and no CRLF', 'alpha\nbeta\rgamma\n']
  ])('returns a %s file to clean after typing and undoing', (_label, disk) => {
    const change = mountHandler(editTab(), {
      fileContents: { a: { content: disk, isBinary: false } }
    })
    const { typed, undone } = typeAndUndo(change, loadModel(disk))
    expect(typed.dirty).toBe(true)
    expect(undone).toEqual({ dirty: false, draft: undefined })
  })

  // A retained model keeps its ending when the file is rewritten on disk with another one.
  it.each([
    ['LF-majority mixed', 'alpha\nbeta\r\ngamma\ndelta\n', monaco.editor.EndOfLineSequence.CRLF],
    ['uniform LF', 'alpha\nbeta\ngamma\n', monaco.editor.EndOfLineSequence.CRLF],
    ['uniform CRLF', 'alpha\r\nbeta\r\ngamma\r\n', monaco.editor.EndOfLineSequence.LF]
  ])('returns a %s file to clean when the model holds the other ending', (_label, disk, eol) => {
    const change = mountHandler(editTab(), {
      fileContents: { a: { content: disk, isBinary: false } }
    })
    const { typed, undone } = typeAndUndo(change, loadModel(disk, eol))
    expect(typed.dirty).toBe(true)
    expect(undone).toEqual({ dirty: false, draft: undefined })
  })

  it('ignores Markdown trailing whitespace in a mixed file but not a real edit', () => {
    const disk = '# Title\r\n\nbody\r\n'
    const change = mountHandler(editTab('markdown'), {
      fileContents: { a: { content: disk, isBinary: false } }
    })
    change('# Title\r\n\r\nbody\r\n  ')
    expect(tabState().dirty).toBe(false)
    change('# Title\r\n\r\nbody!\r\n')
    expect(tabState().dirty).toBe(true)
  })

  it('keeps the clean view’s text while comparing a later undo against the accepted disk', () => {
    const loaded = { a: { content: 'opened', isBinary: false } }
    const fileContents = withKeptEditorText(loaded, 'a', 'external', false)
    const change = mountHandler(editTab(), { fileContents })
    const { undone } = typeAndUndo(change, loadModel(fileContents.a.content))
    expect(undone).toEqual({ dirty: true, draft: 'opened' })
  })

  it('keeps an undo to the opened diff text dirty after Keep My Edits accepts a newer disk baseline', () => {
    const loaded: DiffContent = {
      kind: 'text',
      originalContent: '',
      modifiedContent: 'opened\n',
      originalIsBinary: false,
      modifiedIsBinary: false
    }
    const diffContents = withDiffDiskText({ a: loaded }, 'a', 'external\r\n', 'keep')
    const change = mountHandler(editTab('plaintext', 'diff'), { diffContents })
    const { undone } = typeAndUndo(change, loadModel('opened\n'))
    expect(undone).toEqual({ dirty: true, draft: 'opened\n' })
    change('external\n')
    expect(tabState().dirty).toBe(false)

    const failed = withDiffDiskText(diffContents, 'a', undefined, 'keep')
    const afterFailure = mountHandler(editTab('plaintext', 'diff'), { diffContents: failed })
    const retry = typeAndUndo(afterFailure, loadModel('external\n'))
    expect(retry.undone).toEqual({ dirty: true, draft: 'external\n' })
  })

  it('retains an undo to previously accepted text while a newer disk conflict is unresolved', () => {
    const change = mountHandler(editTab(), {
      fileContents: { a: { content: 'accepted', isBinary: false } }
    })
    const model = loadModel('accepted')
    const { undone } = typeAndUndo((text) => {
      change(text)
      useAppStore.getState().setExternalMutation('a', 'changed')
    }, model)
    expect(undone).toEqual({ dirty: true, draft: 'accepted' })
  })

  it('returns a mixed file in the diff view to clean after typing and undoing', () => {
    const disk = 'alpha\r\nbeta\ngamma\r\n'
    const change = mountHandler(editTab('plaintext', 'diff'), {
      diffContents: {
        a: {
          kind: 'text',
          originalContent: '',
          modifiedContent: disk,
          originalIsBinary: false,
          modifiedIsBinary: false
        }
      }
    })
    const { typed, undone } = typeAndUndo(change, loadModel(disk))
    expect(typed.dirty).toBe(true)
    expect(undone.dirty).toBe(false)
  })
})
