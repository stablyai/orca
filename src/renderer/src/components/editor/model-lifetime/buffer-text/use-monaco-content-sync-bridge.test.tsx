// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { writeLocalTextFileWithDiskPrecondition } from '../../../../../../main/filesystem/local-file-io/local-disk-write-precondition'
import { getDiskBaselineSignature } from '../../../../../../shared/file-write/disk-baseline-signature'
import { __clearSelfWriteRegistryForTests } from '../../external-changes/editor-self-write-registry'
import { createEditorSaveQueue } from '../../save/queue/editor-save-queue'
import { markExistingFileModel } from './existing-file-line-ending'
import { useEditorContentChangeHandler } from './use-editor-content-change-handler'
import { useMonacoContentSyncBridge } from './use-monaco-content-sync-bridge'

vi.mock('@/lib/workspace/ownership/connection-context', () => ({
  getConnectionIdForFile: () => undefined
}))

const FILE_ID = 'a'
let dir: string
let filePath: string
const models: monaco.editor.ITextModel[] = []

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  dir = mkdtempSync(join(tmpdir(), 'orca-bridge-eol-'))
  filePath = join(dir, 'a.txt')
  const eventTarget = new EventTarget()
  vi.stubGlobal('window', {
    addEventListener: eventTarget.addEventListener.bind(eventTarget),
    removeEventListener: eventTarget.removeEventListener.bind(eventTarget),
    dispatchEvent: eventTarget.dispatchEvent.bind(eventTarget),
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    api: {
      fs: {
        writeFile: async (args: {
          filePath: string
          content: string
          diskPrecondition?: Parameters<typeof writeLocalTextFileWithDiskPrecondition>[2]
        }) =>
          writeLocalTextFileWithDiskPrecondition(
            args.filePath,
            args.content,
            args.diskPrecondition
          ),
        deletePath: async () => {},
        stat: async () => ({ size: 0, isDirectory: false, mtime: 0 })
      }
    }
  })
})

afterEach(() => {
  cleanup()
  models.splice(0).forEach((model) => model.dispose())
  __clearSelfWriteRegistryForTests()
  vi.unstubAllGlobals()
  rmSync(dir, { recursive: true, force: true })
})

/** A clean tab on a file the editor loaded as `initial`, wired to the real hooks, store and save queue. */
function openTab(initial: string) {
  writeFileSync(filePath, initial)
  const file: OpenFile = {
    id: FILE_ID,
    filePath,
    relativePath: 'a.txt',
    worktreeId: 'wt-1',
    language: 'plaintext',
    isDirty: false,
    mode: 'edit'
  }
  useAppStore.setState({
    worktreesByRepo: {
      'repo-1': [makeWorktree({ id: 'wt-1', repoId: 'repo-1', path: dir, hostId: 'local' })]
    },
    detectedWorktreesByRepo: {},
    openFiles: [file],
    editorDrafts: {},
    activeWorktreeId: 'wt-1'
  })
  useAppStore.getState().setLastKnownDiskSignature(FILE_ID, getDiskBaselineSignature(initial))

  const model = monaco.editor.createModel(initial, 'plaintext')
  models.push(model)
  markExistingFileModel(model)
  // The bridge only needs the model and its change events from the mounted editor.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a double of the few editor members the bridge calls, over a real Monaco model.
  const mountedEditor = {
    getModel: () => model,
    getValue: () => model.getValue(),
    saveViewState: () => null,
    restoreViewState: () => {},
    pushUndoStop: () => {
      model.pushStackElement()
      return true
    },
    onDidChangeModelContent: (listener: () => void) => model.onDidChangeContent(listener)
  } as unknown as monaco.editor.IStandaloneCodeEditor

  const changeHandler = renderHook(() =>
    useEditorContentChangeHandler({
      fileContents: { [FILE_ID]: { content: initial, isBinary: false } },
      diffContents: {}
    })
  )
  const bridge = renderHook(
    ({ content }: { content: string }) =>
      useMonacoContentSyncBridge({
        editorRef: { current: mountedEditor },
        mountedEditor,
        content,
        contentRef: { current: content },
        contentSyncModeRef: { current: 'undoable' },
        modelKey: model.uri.toString(),
        fileId: FILE_ID,
        onContentChange: (value) => changeHandler.result.current(file, value)
      }),
    { initialProps: { content: initial } }
  )

  return {
    model,
    /** The disk text changed outside the editor and the tab, still clean, reloads it. */
    reload(disk: string) {
      writeFileSync(filePath, disk)
      useAppStore.getState().setLastKnownDiskSignature(FILE_ID, getDiskBaselineSignature(disk))
      act(() => bridge.rerender({ content: disk }))
    },
    typeAtEnd(text: string) {
      act(() => {
        model.pushEditOperations(
          [],
          [{ range: model.getFullModelRange().collapseToEnd(), text }],
          () => null
        )
      })
    },
    tab: () => useAppStore.getState().openFiles[0],
    draft: () => useAppStore.getState().editorDrafts[FILE_ID],
    async save() {
      const queue = createEditorSaveQueue(useAppStore)
      try {
        return await queue.queueSave(useAppStore.getState().openFiles[0], model.getValue())
      } finally {
        queue.dispose()
      }
    }
  }
}

describe('a clean tab reloading its file from disk', () => {
  it.each([
    {
      name: 'LF text over a CRLF file',
      before: 'one\r\ntwo\r\n',
      after: 'one\ntwo\n',
      saved: 'one\ntwo\nthree'
    },
    {
      name: 'CRLF text over an LF file',
      before: 'one\ntwo\n',
      after: 'one\r\ntwo\r\n',
      saved: 'one\r\ntwo\r\nthree'
    },
    {
      name: 'LF text with new lines over a CRLF file',
      before: 'one\r\ntwo\r\n',
      after: 'one\nTWO\nlast\n',
      saved: 'one\nTWO\nlast\nthree'
    },
    {
      name: 'CRLF text again (control)',
      before: 'one\r\ntwo\r\n',
      after: 'one\r\nTWO\r\n',
      saved: 'one\r\nTWO\r\nthree'
    },
    {
      name: 'LF text again (control)',
      before: 'one\ntwo\n',
      after: 'one\nTWO\n',
      saved: 'one\nTWO\nthree'
    }
  ])('saves $name with the ending it was reloaded with', async ({ before, after, saved }) => {
    const tab = openTab(before)

    tab.reload(after)
    tab.typeAtEnd('three')

    expect(await tab.save()).toBe('written')
    expect(readFileSync(filePath, 'utf8')).toBe(saved)
  })

  it('does not mark the tab dirty when only the line ending changed', () => {
    const tab = openTab('one\r\ntwo\r\n')

    tab.reload('one\ntwo\n')

    expect(tab.model.getEOL()).toBe('\n')
    expect(tab.tab().isDirty).toBe(false)
    expect(tab.draft()).toBeUndefined()
  })

  it('keeps the model ending of a file that is still mostly CRLF', async () => {
    const tab = openTab('one\r\ntwo\r\nthree\r\n')

    tab.reload('one\ntwo\r\nthree\r\nfour\r\n')
    tab.typeAtEnd('five')

    expect(tab.model.getEOL()).toBe('\r\n')
    expect(await tab.save()).toBe('written')
    expect(readFileSync(filePath, 'utf8')).toBe('one\r\ntwo\r\nthree\r\nfour\r\nfive')
  })

  it('keeps the text and ending of a tab with unsaved edits', () => {
    const tab = openTab('one\r\ntwo\r\n')
    tab.typeAtEnd('three')
    useAppStore.getState().clearEditorDraft(FILE_ID)
    expect(tab.tab().isDirty).toBe(true)

    tab.reload('one\ntwo\n')

    expect(tab.model.getEOL()).toBe('\r\n')
    expect(tab.model.getValue()).toBe('one\r\ntwo\r\nthree')
  })
})
