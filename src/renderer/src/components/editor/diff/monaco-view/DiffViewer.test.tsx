// @vitest-environment happy-dom
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { loader } from '@monaco-editor/react'
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { GitDiffTextResult } from '../../../../../../shared/git/diff/git-diff-compare-types'
import { useEditorContentChangeHandler } from '../../model-lifetime/buffer-text/use-editor-content-change-handler'
import DiffViewer from './DiffViewer'
import {
  BOM,
  DIFF_BOM_FILES,
  createDiffBomRepo,
  hexOf,
  readUnstagedTextDiff,
  resetDiffBomFiles,
  stubDiffEditorCanvas
} from './diff-bom-repo.test-fixture'

vi.mock('@/lib/editor/monaco/monaco-setup', async () => ({
  monaco: await import('monaco-editor/esm/vs/editor/editor.api.js')
}))

let repo = ''

beforeAll(() => {
  loader.config({ monaco })
  repo = createDiffBomRepo()
})

afterAll(() => {
  rmSync(repo, { recursive: true, force: true })
})

beforeEach(() => {
  resetDiffBomFiles(repo)
  stubDiffEditorCanvas()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

/** The unstaged diff tab of one file: the store holds its draft and dirty flag, as in the editor panel. */
function DiffTab({
  file,
  diff,
  onSave
}: {
  file: OpenFile
  diff: GitDiffTextResult
  onSave: (content: string) => void
}): React.JSX.Element {
  const draft = useAppStore((s) => s.editorDrafts[file.id])
  const changeHandler = useEditorContentChangeHandler({
    fileContents: {},
    diffContents: { [file.id]: diff }
  })
  return (
    <DiffViewer
      modelKey={file.id}
      originalModelKey={`${file.id}:original`}
      modifiedModelKey={`${file.id}:modified`}
      originalContent={diff.originalContent}
      modifiedContent={draft ?? diff.modifiedContent}
      language="plaintext"
      filePath={join(repo, file.relativePath)}
      relativePath={file.relativePath}
      sideBySide
      editable
      onContentChange={(content) => changeHandler(file, content)}
      onSave={onSave}
    />
  )
}

async function openUnstagedTab(name: string): Promise<{
  file: OpenFile
  modified: monaco.editor.ICodeEditor
  saved: string[]
}> {
  const diff = readUnstagedTextDiff(repo, name)
  const file: OpenFile = {
    id: `diff:${name}`,
    filePath: join(repo, name),
    relativePath: name,
    worktreeId: 'wt-bom',
    language: 'plaintext',
    isDirty: false,
    mode: 'diff',
    diffSource: 'unstaged'
  }
  useAppStore.setState({ openFiles: [file], editorDrafts: {} })
  const saved: string[] = []
  render(
    <DiffTab
      file={file}
      diff={diff}
      // The save queue writes the draft when there is one, else the text the shortcut passed.
      onSave={(content) => saved.push(useAppStore.getState().editorDrafts[file.id] ?? content)}
    />
  )
  await waitFor(() => expect(monaco.editor.getDiffEditors()).toHaveLength(1))
  const modified = monaco.editor.getDiffEditors()[0].getModifiedEditor()
  // The mount handler installs the save shortcut and then focuses the editor.
  await waitFor(() => expect(modified.hasTextFocus()).toBe(true))
  return { file, modified, saved }
}

function pressSave(editor: monaco.editor.ICodeEditor): void {
  act(() => {
    editor
      .getContainerDomNode()
      .dispatchEvent(
        new KeyboardEvent('keydown', { key: 's', code: 'KeyS', ctrlKey: true, bubbles: true })
      )
  })
}

describe('saving an unstaged diff tab', () => {
  it.each(DIFF_BOM_FILES)('saves $name back byte for byte when nothing was edited', async (row) => {
    const { modified, saved } = await openUnstagedTab(row.name)

    pressSave(modified)

    expect(saved.map(hexOf)).toEqual([hexOf(row.changed)])
  })

  it.each(DIFF_BOM_FILES)('saves $name with the edit and keeps its start bytes', async (row) => {
    const { modified, saved } = await openUnstagedTab(row.name)
    act(() => {
      modified.getModel()?.applyEdits([{ range: new monaco.Range(1, 1, 1, 1), text: '# ' }])
    })

    pressSave(modified)

    const start = row.changed.startsWith(BOM) ? BOM : ''
    expect(saved.map(hexOf)).toEqual([hexOf(`${start}# ${row.changed.slice(start.length)}`)])
    expect(modified.getModel()?.getValue().includes(BOM)).toBe(false)
  })

  it.each([
    { name: 'bom.ps1', eol: '\n' },
    { name: 'bom-crlf.ps1', eol: '\r\n' }
  ])('saves $name with a typed new line in the file ending after its BOM', async (row) => {
    const { modified, saved } = await openUnstagedTab(row.name)
    act(() => {
      modified.getModel()?.applyEdits([{ range: new monaco.Range(1, 1, 1, 1), text: 'new\n' }])
    })

    pressSave(modified)

    expect(saved.map(hexOf)).toEqual([hexOf(`${BOM}new${row.eol}alpha${row.eol}BETA${row.eol}`)])
  })

  it('does not call a BOM file edited back to its saved text dirty', async () => {
    const { file, modified } = await openUnstagedTab('bom.ps1')
    const model = modified.getModel()

    act(() => {
      model?.applyEdits([{ range: new monaco.Range(1, 1, 1, 1), text: 'x' }])
    })
    expect(useAppStore.getState().openFiles[0].isDirty).toBe(true)
    act(() => {
      model?.applyEdits([{ range: new monaco.Range(1, 1, 1, 2), text: '' }])
    })

    expect(useAppStore.getState().openFiles.find((open) => open.id === file.id)?.isDirty).toBe(
      false
    )
  })
})
