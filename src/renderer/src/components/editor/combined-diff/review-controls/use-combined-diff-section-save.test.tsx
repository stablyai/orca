// @vitest-environment happy-dom
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { useLayoutEffect, useRef, useState } from 'react'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { loader } from '@monaco-editor/react'
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { DiffSectionItem } from '../../diff/sections/DiffSectionItem'
import type { DiffSection } from '../../diff/sections/diff-section-types'
import {
  BOM,
  DIFF_BOM_FILES,
  createDiffBomRepo,
  hexOf,
  readUnstagedTextDiff,
  resetDiffBomFiles,
  stubDiffEditorCanvas
} from '../../diff/monaco-view/diff-bom-repo.test-fixture'
import { useCombinedDiffSectionSave } from './use-combined-diff-section-save'

vi.mock('@/lib/editor/monaco/monaco-setup', async () => ({
  monaco: await import('monaco-editor/esm/vs/editor/editor.api.js')
}))
const saved = vi.hoisted(() => ({ paths: new Array<string>() }))
vi.mock('../../save/queue/editor-save-disk-precondition', async (importOriginal) => {
  const { writeFileSync: write } = await import('node:fs')
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    writeEditorSave: async (_context: unknown, absolutePath: string, content: string) => {
      write(absolutePath, content, 'utf8')
      saved.paths.push(absolutePath)
      return { ok: true }
    }
  }
})

const WORKTREE_ID = 'wt-bom'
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
  saved.paths.length = 0
  stubDiffEditorCanvas()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function SectionHost({
  initial,
  onReady
}: {
  initial: DiffSection
  onReady: (api: {
    sections: DiffSection[]
    modified: monaco.editor.ICodeEditor | undefined
  }) => void
}): React.JSX.Element {
  const [sections, setSections] = useState([initial])
  const [, setHeights] = useState<Record<number, number>>({})
  const sectionsRef = useRef(sections)
  useLayoutEffect(() => {
    sectionsRef.current = sections
  })
  const { handleSectionSaveRef, modifiedEditorsRef } = useCombinedDiffSectionSave({
    file: initial.operation!.file,
    sectionsRef,
    setSections
  })
  useLayoutEffect(() => {
    onReady({ sections, modified: modifiedEditorsRef.current.get(0) })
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
      setSectionHeights={setHeights}
      setSections={setSections}
      modifiedEditorsRef={modifiedEditorsRef}
      handleSectionSaveRef={handleSectionSaveRef}
    />
  )
}

async function openUnstagedSection(name: string): Promise<{
  latest: () => { sections: DiffSection[]; modified: monaco.editor.ICodeEditor | undefined }
}> {
  const diff = readUnstagedTextDiff(repo, name)
  const file: OpenFile = {
    id: `diff:${name}`,
    filePath: repo,
    relativePath: name,
    worktreeId: WORKTREE_ID,
    language: 'plaintext',
    isDirty: false,
    mode: 'diff',
    diffSource: 'unstaged'
  }
  const section: DiffSection = {
    key: name,
    path: name,
    status: 'modified',
    area: 'unstaged',
    originalContent: diff.originalContent,
    modifiedContent: diff.modifiedContent,
    collapsed: false,
    loading: false,
    dirty: false,
    diffResult: diff,
    largeDiffRenderLimit: null,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the save hook reads only file, assertCurrent and mutationContext.
    operation: {
      file,
      assertCurrent: () => {},
      mutationContext: () => ({ target: { kind: 'local' } })
    } as unknown as DiffSection['operation']
  }
  let latest: { sections: DiffSection[]; modified: monaco.editor.ICodeEditor | undefined } = {
    sections: [section],
    modified: undefined
  }
  render(<SectionHost initial={section} onReady={(api) => (latest = api)} />)
  await waitFor(() => expect(latest.modified).toBeDefined())
  return { latest: () => latest }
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

const bytesOf = (name: string): string => readFileSync(join(repo, name)).toString('hex')

describe('saving an unstaged diff section', () => {
  it.each(DIFF_BOM_FILES)(
    'writes $name back byte for byte when nothing was edited',
    async (row) => {
      const { latest } = await openUnstagedSection(row.name)

      pressSave(latest().modified!)

      await waitFor(() => expect(saved.paths).toHaveLength(1))
      expect(bytesOf(row.name)).toBe(hexOf(row.changed))
    }
  )

  it.each(DIFF_BOM_FILES)('writes $name with the edit and keeps its start bytes', async (row) => {
    const { latest } = await openUnstagedSection(row.name)
    const model = latest().modified!.getModel()!
    act(() => {
      model.applyEdits([{ range: new monaco.Range(1, 1, 1, 1), text: '# ' }])
    })

    pressSave(latest().modified!)

    await waitFor(() => expect(saved.paths).toHaveLength(1))
    const start = row.changed.startsWith(BOM) ? BOM : ''
    expect(bytesOf(row.name)).toBe(hexOf(`${start}# ${row.changed.slice(start.length)}`))
    await waitFor(() => expect(latest().sections[0].dirty).toBe(false))
    expect(model.getValue().includes(BOM)).toBe(false)
  })

  it('does not call a BOM file edited back to its saved text dirty', async () => {
    const { latest } = await openUnstagedSection('bom.ps1')
    const model = latest().modified!.getModel()!

    act(() => {
      model.applyEdits([{ range: new monaco.Range(1, 1, 1, 1), text: 'x' }])
    })
    expect(latest().sections[0].dirty).toBe(true)
    act(() => {
      model.applyEdits([{ range: new monaco.Range(1, 1, 1, 2), text: '' }])
    })

    expect(latest().sections[0].dirty).toBe(false)
  })
})
