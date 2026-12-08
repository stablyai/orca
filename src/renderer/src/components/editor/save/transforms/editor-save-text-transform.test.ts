import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { createEditorStore } from '../../autosave/editor-autosave-controller-test-fixture'
import { registerPendingEditorFlush } from '../flush/editor-pending-flush'
import { fakeModel, registerModel } from '../queue/editor-save-model-fixture'
import { adoptEditorSaveText } from './editor-save-text-transform'

const BEFORE = 'x  =  1\n'
const AFTER = 'x = 1\n'

function tab(id: string, patch: Partial<OpenFile> = {}): OpenFile {
  return {
    id,
    filePath: '/repo/a.ts',
    relativePath: 'a.ts',
    worktreeId: 'wt-1',
    language: 'typescript',
    isDirty: false,
    mode: 'edit',
    ...patch
  }
}

describe('adoptEditorSaveText', () => {
  const cleanups: (() => void)[] = []
  afterEach(() => {
    cleanups.splice(0).forEach((cleanup) => cleanup())
    vi.restoreAllMocks()
  })

  function setup(openFiles: OpenFile[]) {
    const store = createEditorStore()
    store.setState({ openFiles })
    return store
  }

  it('hands the formatted text to a dirty buffer that still holds the formatter input', async () => {
    const store = setup([tab('a', { isDirty: true })])
    store.getState().setEditorDraft('a', BEFORE)

    await adoptEditorSaveText(store, 'a', BEFORE, AFTER)

    expect(store.getState().editorDrafts.a).toBe(AFTER)
  })

  it('hands the formatted text to a clean buffer that has no draft', async () => {
    const store = setup([tab('a')])

    await adoptEditorSaveText(store, 'a', BEFORE, AFTER)

    expect(store.getState().editorDrafts.a).toBe(AFTER)
    expect(store.getState().openFiles[0].isDirty).toBe(true)
  })

  it('leaves a clean buffer alone when the formatter changed nothing', async () => {
    const store = setup([tab('a')])

    await adoptEditorSaveText(store, 'a', BEFORE, BEFORE)

    expect(store.getState().editorDrafts.a).toBeUndefined()
    expect(store.getState().openFiles[0].isDirty).toBe(false)
  })

  it('keeps text typed into a clean buffer while the formatter ran', async () => {
    const store = setup([tab('a')])
    const unregister = registerPendingEditorFlush('a', () => {
      store.getState().setEditorDraft('a', 'typed')
      store.getState().markFileDirty('a', true)
    })
    cleanups.push(unregister)

    await adoptEditorSaveText(store, 'a', BEFORE, AFTER)

    expect(store.getState().editorDrafts.a).toBe('typed')
  })

  it('keeps pending view input that a clean buffer cannot see yet', async () => {
    const store = setup([tab('a')])
    cleanups.push(
      registerPendingEditorFlush(
        'a',
        () => {},
        () => true
      )
    )

    await adoptEditorSaveText(store, 'a', BEFORE, AFTER)

    expect(store.getState().editorDrafts.a).toBeUndefined()
  })

  it('writes the formatted text into the open editor model of a clean file', async () => {
    const store = setup([tab('a')])
    const { state, model } = fakeModel(BEFORE)
    cleanups.push(registerModel(model))

    await adoptEditorSaveText(store, 'a', BEFORE, AFTER)

    expect(state.text).toBe(AFTER)
    expect(store.getState().editorDrafts.a).toBe(AFTER)
  })

  it('does not overwrite an open model that no longer matches the formatter input', async () => {
    const store = setup([tab('a')])
    const { state, model } = fakeModel('typed\n')
    cleanups.push(registerModel(model))

    await adoptEditorSaveText(store, 'a', BEFORE, AFTER)

    expect(state.edits).toBe(0)
    expect(store.getState().editorDrafts.a).toBeUndefined()
  })

  it('hands the formatted text to every view of one record', async () => {
    const store = setup([tab('a'), tab('b')])

    await adoptEditorSaveText(store, 'a', BEFORE, AFTER)

    expect(store.getState().editorDrafts.a).toBe(AFTER)
    expect(store.getState().editorDrafts.b).toBe(AFTER)
    expect(store.getState().openFiles.map((file) => file.isDirty)).toEqual([true, true])
  })
})
