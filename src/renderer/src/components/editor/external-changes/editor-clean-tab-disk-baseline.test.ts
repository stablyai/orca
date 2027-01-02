// @vitest-environment happy-dom
import { mkdtemp, readFile, rmdir, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js'
import { act, renderHook } from '@testing-library/react'
import { useLayoutEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LocalFileContent } from '#shared/file-content/local-file-content'
import { getDiskBaselineSignature } from '#shared/file-write/disk-baseline-signature'
import type {
  FileWriteDiskPrecondition,
  FileWriteResult
} from '#shared/file-write/file-write-disk-precondition'
import { editorTabModelUri } from '@/lib/editor/monaco/editor-code-view-tab'
import { useAppStore } from '@/store/index'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { stubCanvasMeasureText } from '@/test-support/monaco/canvas-measure-text-stub'
import * as csv from '../csv/preview/csv-file-content'
import { useEditorPanelContentState } from '../loading/useEditorPanelContentState'
import { syncContentUpdate } from '../model-lifetime/buffer-text/monaco-content-sync'
import { editorSavePrecondition } from '../save/queue/editor-save-disk-precondition'
import { stampCleanTabDiskBaseline } from './editor-clean-tab-disk-baseline'

// Exercise both sides of the read without including main-process code in the renderer project.
const { readLocalFileContent, readLocalLogSnapshot } = await vi.importActual<{
  readLocalFileContent(path: string): Promise<LocalFileContent>
  readLocalLogSnapshot(path: string): Promise<LocalFileContent>
}>('../../../../../main/filesystem/local-file-io/filesystem-file-content-inspection')
const { writeLocalTextFileWithDiskPrecondition } = await vi.importActual<{
  writeLocalTextFileWithDiskPrecondition(
    path: string,
    text: string,
    guard: FileWriteDiskPrecondition
  ): Promise<FileWriteResult>
}>('../../../../../main/filesystem/local-file-io/local-disk-write-precondition')

it('keeps a trailing-whitespace draft of a mixed-ending Markdown file across a reload', () => {
  const disk = '# Title\r\n\nbody\r\n'
  // Monaco holds the file with CRLF throughout; the user only added trailing spaces.
  const draft = '# Title\r\n\r\nbody\r\n  '
  useAppStore.setState({
    openFiles: [
      {
        id: 'a',
        filePath: '/repo/a.md',
        relativePath: 'a.md',
        worktreeId: 'wt-1',
        language: 'markdown',
        isDirty: false,
        mode: 'edit',
        lastKnownDiskSignature: getDiskBaselineSignature(disk)
      }
    ],
    editorDrafts: { a: draft }
  })
  stampCleanTabDiskBaseline('a', { content: disk, isBinary: false })
  expect(useAppStore.getState().editorDrafts.a).toBe(draft)
})

// Data loss: the mark outlived the file's return, so autosave never wrote the text typed in the diff.
it('does not mark a diff as changed when its missing file reads as empty text', () => {
  useAppStore.setState({
    openFiles: [
      {
        id: 'diff',
        filePath: '/repo/a.ts',
        relativePath: 'a.ts',
        worktreeId: 'wt-1',
        language: 'typescript',
        isDirty: true,
        mode: 'diff',
        diffSource: 'unstaged',
        lastKnownDiskSignature: getDiskBaselineSignature('text')
      }
    ],
    editorDrafts: { diff: 'text typed' }
  })
  stampCleanTabDiskBaseline('diff', { content: '', isBinary: false })
  expect(useAppStore.getState().openFiles[0].externalMutation).toBeUndefined()
})

describe('a local log with an unfinished line', () => {
  const state = useAppStore.getState
  let path: string
  let filePath: string
  beforeEach(async () => {
    path = await mkdtemp(join(tmpdir(), 'view-log-'))
    filePath = join(path, 'session.jsonl')
    await writeFile(filePath, 'ok\npartial')
    const file = {
      filePath,
      language: 'json',
      mode: 'edit' as const,
      runtimeEnvironmentId: null,
      isDirty: false
    }
    useAppStore.setState({
      worktreesByRepo: {
        repo: ['a', 'b'].map((id) => makeWorktree({ id, repoId: 'repo', path, hostId: 'local' }))
      },
      openFiles: [
        { ...file, id: 'edit', worktreeId: 'a', relativePath: 'session.jsonl' },
        {
          ...file,
          id: 'log',
          worktreeId: 'b',
          relativePath: filePath,
          readOnly: true,
          liveTail: true
        }
      ],
      editorDrafts: {}
    })
    const disk = await readLocalFileContent(filePath)
    stampCleanTabDiskBaseline('edit', disk, disk.diskSignature)
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    useAppStore.setState(useAppStore.getInitialState(), true)
    await unlink(filePath)
    await rmdir(path)
  })

  async function refreshLog() {
    const snapshot = await readLocalLogSnapshot(filePath)
    stampCleanTabDiskBaseline('log', snapshot, snapshot.diskSignature)
    return snapshot.content
  }

  it('marks a draft only when the unfinished line changes on disk', async () => {
    state().setEditorDraft('edit', 'draft')
    state().markFileDirty('edit', true)
    await refreshLog()
    expect(state().openFiles[0].externalMutation).toBeUndefined()
    await refreshLog()
    expect(state().openFiles[0].externalMutation).toBeUndefined()
    await writeFile(filePath, 'ok\nchanged')
    await refreshLog()
    expect(state().openFiles[0].externalMutation).toBe('changed')
  })

  it('saves the unfinished line after a sibling log refreshes its model', async () => {
    stubCanvasMeasureText()
    const [edit, log] = state().openFiles
    const uri = (file: typeof edit) =>
      monaco.Uri.parse(editorTabModelUri(state(), file, monaco.Uri))
    const model = monaco.editor.createModel('ok\npartial', 'plaintext', uri(edit))
    const sibling =
      monaco.editor.getModel(uri(log)) ??
      monaco.editor.createModel(model.getValue(), 'plaintext', uri(log))
    const viewer = monaco.editor.create(document.createElement('div'), {
      model: sibling,
      readOnly: true
    })
    try {
      syncContentUpdate(viewer, await refreshLog(), 'read-only-live-tail')
      model.applyEdits([{ range: new monaco.Range(1, 1, 1, 1), text: 'X' }])
      const guard = editorSavePrecondition(state().openFiles[0], 'user')
      if (guard.kind !== 'guarded') {
        throw new Error('missing baseline')
      }
      const result = await writeLocalTextFileWithDiskPrecondition(filePath, model.getValue(), {
        ...guard,
        expectedSignature: guard.signature
      })
      expect(result.ok).toBe(true)
      expect(await readFile(filePath, 'utf8')).toBe('Xok\npartial')
      expect(sibling).not.toBe(model)
    } finally {
      viewer.dispose()
      if (sibling !== model) {
        sibling.dispose()
      }
      model.dispose()
    }
  })

  it('waits for the full file when a log becomes editable', async () => {
    const log = { ...state().openFiles[1], relativePath: 'session.jsonl' }
    useAppStore.setState({ openFiles: [log] })
    vi.stubGlobal('api', { fs: { onLocalLogTailChanged: () => () => {} } })
    const full = Promise.withResolvers<LocalFileContent>()
    vi.spyOn(csv, 'readEditorCsvFileContent')
      .mockResolvedValueOnce(await readLocalLogSnapshot(filePath))
      .mockReturnValue(full.promise)
    const drawn: unknown[] = []
    const panel = renderHook(() => {
      const shown = useEditorPanelContentState({
        openFiles: state().openFiles,
        activeFile: state().openFiles[0],
        isChangesMode: false,
        editorViewMode: {},
        gitStatusEntries: undefined
      })
      useLayoutEffect(() => void drawn.push(shown.fileContents.log))
      return shown
    })
    try {
      await act(async () => {})
      expect(panel.result.current.fileContents.log.content).toBe('ok\n')
      await act(async () => {
        useAppStore.setState({
          openFiles: [{ ...state().openFiles[0], readOnly: undefined, liveTail: undefined }]
        })
        panel.rerender()
      })
      expect(panel.result.current.fileContents.log).toBeUndefined()
      await act(async () => full.resolve(await readLocalFileContent(filePath)))
      expect(panel.result.current.fileContents.log.content).toBe('ok\npartial')
      // A link opening the file again must not look for its heading in the text about to be replaced.
      drawn.length = 0
      useAppStore.setState({ openFiles: [{ ...state().openFiles[0], fileContentReloadNonce: 1 }] })
      await act(async () => panel.rerender())
      expect(drawn[0]).toMatchObject({ content: 'ok\npartial', isStale: true })
      expect(panel.result.current.fileContents.log.isStale).toBeFalsy()
    } finally {
      panel.unmount()
    }
  })

  it.each([
    { name: 'the same path', relativePath: () => filePath },
    { name: 'its workspace path', relativePath: () => 'session.jsonl' }
  ])(
    'loads the full file when a hidden log reopens for editing under $name during its read',
    async ({ relativePath }) => {
      // Loaded contents are cached by tab id.
      const log = { ...state().openFiles[1], id: `log:${relativePath()}` }
      const other = { ...log, id: 'other', filePath: join(path, 'other') }
      useAppStore.setState({ openFiles: [log, other] })
      vi.stubGlobal('api', {
        fs: {
          onLocalLogTailChanged: () => () => {},
          startLocalLogTail: () => new Promise(() => {})
        }
      })
      const snapshot = Promise.withResolvers<LocalFileContent>()
      let logReads = 0
      let fullReads = 0
      vi.spyOn(csv, 'readEditorCsvFileContent').mockImplementation(async (read) => {
        if (read.filePath !== filePath) {
          return { content: 'other', isBinary: false }
        }
        if (!read.includeLocalLogMetadata) {
          fullReads++
          return readLocalFileContent(filePath)
        }
        return logReads++ === 0 ? readLocalLogSnapshot(filePath) : snapshot.promise
      })
      const mount = () =>
        renderHook(
          ({ active }) =>
            useEditorPanelContentState({
              openFiles: state().openFiles,
              activeFile: state().openFiles[active],
              isChangesMode: false,
              editorViewMode: {},
              gitStatusEntries: undefined
            }),
          { initialProps: { active: 0 } }
        )
      const first = mount()
      await vi.waitFor(() =>
        expect(first.result.current.fileContents[log.id]?.content).toBe('ok\n')
      )
      first.unmount()
      const panel = mount()
      try {
        await vi.waitFor(() => expect(logReads).toBe(2))
        await act(async () => panel.rerender({ active: 1 }))
        await act(async () => {
          const [current, ...rest] = state().openFiles
          const editable = { ...current, readOnly: undefined, liveTail: undefined }
          useAppStore.setState({
            openFiles: [{ ...editable, relativePath: relativePath() }, ...rest]
          })
          panel.rerender({ active: 0 })
        })
        await act(async () => snapshot.resolve(await readLocalLogSnapshot(filePath)))
        await vi.waitFor(() =>
          expect(panel.result.current.fileContents[log.id]?.content).toBe('ok\npartial')
        )
        expect(fullReads).toBe(1)
      } finally {
        panel.unmount()
      }
    }
  )
})
