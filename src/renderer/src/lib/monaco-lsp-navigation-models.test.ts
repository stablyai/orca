// @vitest-environment happy-dom
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  clearLspNavigationModels,
  prepareLspNavigationModels
} from './monaco-lsp-navigation-models'

const context = {
  modelUri: 'file:///repo/Seat.kt',
  worktreePath: '/repo',
  filePath: '/repo/Seat.kt',
  worktreeId: 'remote',
  languageId: 'kotlin',
  content: '',
  connectionId: 'ssh-1',
  documentId: 'doc-1'
}
const location = {
  uri: 'file:///repo/Caller.kt',
  range: { start: { line: 1, character: 4 }, end: { line: 1, character: 10 } }
}

function installFsApi(
  readFile: (args: {
    filePath: string
    connectionId?: string
  }) => Promise<{ content: string; isBinary: boolean }>
): void {
  Object.defineProperty(window, 'api', {
    value: { fs: { readFile } },
    configurable: true
  })
}

afterEach(() => {
  clearLspNavigationModels(context.modelUri)
  for (const model of monaco.editor.getModels()) {
    model.dispose()
  }
  vi.restoreAllMocks()
  Reflect.deleteProperty(window, 'api')
})

describe('LSP navigation preview models', () => {
  it('reads each destination once on its SSH host and disposes owned previews', async () => {
    const readFile = vi.fn(async () => ({ content: 'fun caller() {}', isBinary: false }))
    installFsApi(readFile)
    const createModelSpy = vi.spyOn(monaco.editor, 'createModel')

    const result = await prepareLspNavigationModels(
      monaco,
      context,
      [location, location],
      () => true
    )

    expect(readFile).toHaveBeenCalledExactlyOnceWith({
      filePath: '/repo/Caller.kt',
      connectionId: 'ssh-1'
    })
    expect(createModelSpy).toHaveBeenCalledTimes(1)
    expect(result[0].uri.query).toContain('orca-lsp=doc-1')
    expect(result[1].uri).toBe(result[0].uri)
    const previewModel = createModelSpy.mock.results[0]?.value
    expect(previewModel?.isDisposed()).toBe(false)

    clearLspNavigationModels(context.modelUri)
    expect(previewModel?.isDisposed()).toBe(true)
  })

  it('uses the current unsaved buffer for an already-open destination', async () => {
    const readFile = vi.fn(async () => ({ content: 'fun caller() {}', isBinary: false }))
    installFsApi(readFile)
    const openModel = monaco.editor.createModel('unsaved edit', 'kotlin')
    const createModelSpy = vi.spyOn(monaco.editor, 'createModel')

    await prepareLspNavigationModels(
      monaco,
      context,
      [location],
      () => true,
      () => openModel
    )

    expect(readFile).not.toHaveBeenCalled()
    expect(createModelSpy).toHaveBeenCalledWith('unsaved edit', 'kotlin', expect.anything())
  })

  it('discards a read that finishes after its source document closes', async () => {
    let finish!: (file: { content: string; isBinary: boolean }) => void
    const pending = new Promise<{ content: string; isBinary: boolean }>((resolve) => {
      finish = resolve
    })
    installFsApi(() => pending)
    const createModelSpy = vi.spyOn(monaco.editor, 'createModel')

    const result = prepareLspNavigationModels(monaco, context, [location], () => true)
    clearLspNavigationModels(context.modelUri)
    finish({ content: 'late', isBinary: false })

    expect(await result).toEqual([])
    expect(createModelSpy).not.toHaveBeenCalled()
  })

  it('keeps the original model URI for declaration-to-usages fallback', async () => {
    const createModelSpy = vi.spyOn(monaco.editor, 'createModel')

    const result = await prepareLspNavigationModels(
      monaco,
      context,
      [{ ...location, uri: context.modelUri }],
      () => true
    )

    expect(result[0].uri.toString()).toBe(context.modelUri)
    expect(createModelSpy).not.toHaveBeenCalled()
  })

  it('matches same-file Windows targets across slash styles without creating a preview', async () => {
    const readFile = vi.fn(async () => ({ content: 'class Main {}', isBinary: false }))
    installFsApi(readFile)
    const createModelSpy = vi.spyOn(monaco.editor, 'createModel')
    const windowsContext = {
      ...context,
      connectionId: undefined,
      modelUri: 'file:///c%3A/repo/app/Main.java',
      worktreePath: 'C:/repo',
      filePath: 'C:\\repo\\app\\Main.java',
      languageId: 'java'
    }

    const result = await prepareLspNavigationModels(
      monaco,
      windowsContext,
      [{ ...location, uri: 'file:///C:/repo/app/Main.java' }],
      () => true
    )

    expect(result[0].uri.toString()).toBe(windowsContext.modelUri)
    expect(readFile).not.toHaveBeenCalled()
    expect(createModelSpy).not.toHaveBeenCalled()
  })
})
