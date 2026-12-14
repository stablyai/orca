// @vitest-environment happy-dom
import { useLayoutEffect, useRef, useState } from 'react'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { loader } from '@monaco-editor/react'
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { GitDiffTextResult } from '../../../../../../shared/git/diff/git-diff-compare-types'
import { useCombinedDiffSectionSave } from '../../combined-diff/review-controls/use-combined-diff-section-save'
import { useEditorContentChangeHandler } from '../../model-lifetime/buffer-text/use-editor-content-change-handler'
import { DiffSectionItem } from '../sections/DiffSectionItem'
import type { DiffSection } from '../sections/diff-section-types'
import DiffViewer from './DiffViewer'

const written = vi.hoisted(() => new Array<string>())
vi.mock('@/lib/editor/monaco/monaco-setup', async () => ({
  monaco: await import('monaco-editor/esm/vs/editor/editor.api.js')
}))
vi.mock('../../save/queue/editor-save-disk-precondition', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  writeEditorSave: async (_context: unknown, _path: string, content: string) => {
    written.push(content)
    return { ok: true }
  }
}))

const BOM = '\uFEFF'
const FILE: OpenFile = {
  id: 'diff:a.ps1',
  filePath: '/repo/a.ps1',
  relativePath: 'a.ps1',
  worktreeId: 'wt-bom',
  language: 'plaintext',
  isDirty: false,
  mode: 'diff',
  diffSource: 'unstaged'
}

const textDiff = (modifiedContent: string): GitDiffTextResult => ({
  kind: 'text',
  originalContent: 'old\n',
  modifiedContent,
  originalIsBinary: false,
  modifiedIsBinary: false
})

beforeAll(() => loader.config({ monaco }))

beforeEach(() => {
  written.length = 0
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState({ openFiles: [FILE] })
  const context = new Proxy<Record<string, unknown>>(
    { measureText: (text: string) => ({ width: text.length * 7 }) },
    { get: (target, key: string) => target[key] ?? (() => {}) }
  )
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Monaco only measures text and draws on this canvas.
    context as unknown as CanvasRenderingContext2D
  )
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function Tab({ diff }: { diff: GitDiffTextResult }): React.JSX.Element {
  const draft = useAppStore((s) => s.editorDrafts[FILE.id])
  const onChange = useEditorContentChangeHandler({
    fileContents: {},
    diffContents: { [FILE.id]: diff }
  })
  return (
    <DiffViewer
      modelKey={FILE.id}
      originalContent={diff.originalContent}
      modifiedContent={draft ?? diff.modifiedContent}
      savedContent={diff.modifiedContent}
      language="plaintext"
      filePath={FILE.filePath}
      relativePath={FILE.relativePath}
      sideBySide
      editable
      onContentChange={(content) => onChange(FILE, content)}
      onSave={(content) => written.push(content)}
    />
  )
}

function Section({
  diff,
  onDirty
}: {
  diff: GitDiffTextResult
  onDirty: (dirty: boolean) => void
}): React.JSX.Element {
  const [sections, setSections] = useState<DiffSection[]>(() => [
    {
      key: 'a.ps1',
      path: 'a.ps1',
      status: 'modified',
      area: 'unstaged',
      originalContent: diff.originalContent,
      modifiedContent: diff.modifiedContent,
      collapsed: false,
      loading: false,
      dirty: false,
      diffResult: diff,
      largeDiffRenderLimit: null,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the save hook reads only these three.
      operation: {
        file: FILE,
        assertCurrent: () => {},
        mutationContext: () => ({ target: { kind: 'local' } })
      } as unknown as DiffSection['operation']
    }
  ])
  const [, setSectionHeights] = useState<Record<number, number>>({})
  const sectionsRef = useRef(sections)
  useLayoutEffect(() => {
    sectionsRef.current = sections
    onDirty(sections[0].dirty)
  })
  const { handleSectionSaveRef, modifiedEditorsRef } = useCombinedDiffSectionSave({
    file: FILE,
    sectionsRef,
    setSections
  })
  return (
    <DiffSectionItem
      section={sections[0]}
      index={0}
      isBranchMode={false}
      sideBySide
      isDark={false}
      sectionHeight={200}
      loadSection={() => {}}
      retrySection={() => {}}
      toggleSection={() => {}}
      openSection={() => {}}
      openSectionTitle="Open"
      setSectionHeights={setSectionHeights}
      setSections={setSections}
      modifiedEditorsRef={modifiedEditorsRef}
      handleSectionSaveRef={handleSectionSaveRef}
    />
  )
}

async function open(
  surface: 'tab' | 'section',
  content: string
): Promise<{
  replace: (startColumn: number, endColumn: number, text: string) => void
  save: () => Promise<string>
  isDirty: () => boolean
}> {
  const diff = textDiff(content)
  let sectionDirty = false
  render(
    surface === 'tab' ? (
      <Tab diff={diff} />
    ) : (
      <Section diff={diff} onDirty={(dirty) => (sectionDirty = dirty)} />
    )
  )
  await waitFor(() => expect(monaco.editor.getDiffEditors()).toHaveLength(1))
  const modified = monaco.editor.getDiffEditors()[0].getModifiedEditor()
  await waitFor(() => expect(modified.getModel()).not.toBeNull())
  await act(async () => {})
  return {
    replace: (startColumn, endColumn, text) =>
      act(() => {
        modified
          .getModel()
          ?.applyEdits([{ range: new monaco.Range(1, startColumn, 1, endColumn), text }])
      }),
    save: async () => {
      act(() => {
        modified
          .getContainerDomNode()
          .dispatchEvent(
            new KeyboardEvent('keydown', { key: 's', code: 'KeyS', ctrlKey: true, bubbles: true })
          )
      })
      await waitFor(() => expect(written).toHaveLength(1))
      return written[0]
    },
    isDirty: () => (surface === 'tab' ? useAppStore.getState().openFiles[0].isDirty : sectionDirty)
  }
}

describe.each(['tab', 'section'] as const)('BOM of a file edited in an unstaged diff %s', (s) => {
  it('is kept, and editing back to the saved text is not dirty', async () => {
    const diff = await open(s, `${BOM}alpha\n`)
    diff.replace(1, 1, 'x')
    expect(diff.isDirty()).toBe(true)
    diff.replace(1, 2, '')
    expect(diff.isDirty()).toBe(false)
    diff.replace(1, 1, '# ')
    expect(await diff.save()).toBe('\uFEFF# alpha\n')
  })

  it('is not added by typing U+FEFF and deleting it again', async () => {
    const diff = await open(s, 'alpha\n')
    diff.replace(1, 1, BOM)
    expect(diff.isDirty()).toBe(true)
    diff.replace(1, 2, '')
    expect(diff.isDirty()).toBe(false)
    expect(await diff.save()).toBe('alpha\n')
  })
})
