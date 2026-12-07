// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type * as Monaco from 'monaco-editor'
import type { Editor as MonacoReactEditorComponent } from '@monaco-editor/react'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { stubCanvasMeasureText } from '@/test-support/monaco/canvas-measure-text-stub'

const WINDOWS_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Orca Chrome/140.0.0.0 Electron/45.6.1 Safari/537.36'

// Electron always exposes EditContext; happy-dom does not, so Monaco would never pick it here.
class FakeEditContext extends EventTarget {
  text = ''
  selectionStart = 0
  selectionEnd = 0
  updateText(): void {}
  updateSelection(): void {}
  updateControlBounds(): void {}
  updateSelectionBounds(): void {}
  updateCharacterBounds(): void {}
  attachedElements(): HTMLElement[] {
    return []
  }
  characterBounds(): DOMRect[] {
    return []
  }
}

let monaco: typeof Monaco
let MonacoReactEditor: typeof MonacoReactEditorComponent
let root: Root | null = null

// The production setup decides the platform once, when it is first imported.
beforeAll(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('EditContext', FakeEditContext)
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(WINDOWS_USER_AGENT)
  stubCanvasMeasureText()
  ;({ monaco } = await import('./monaco-setup'))
  ;({ Editor: MonacoReactEditor } = await import('@monaco-editor/react'))
  // Input paths need no language workers, and the test runtimes cannot load the bundled ones.
  vi.stubGlobal('MonacoEnvironment', undefined)
}, 120_000)

afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.replaceChildren()
})

afterAll(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** Mounts an editor through the same React wrapper the editor surfaces use, and focuses it. */
async function mountEditor(
  options: Monaco.editor.IStandaloneEditorConstructionOptions = {}
): Promise<Monaco.editor.IStandaloneCodeEditor> {
  const host = document.createElement('div')
  document.body.append(host)
  const mounted = Promise.withResolvers<Monaco.editor.IStandaloneCodeEditor>()
  root = createRoot(host)
  await act(async () => {
    root!.render(
      <MonacoReactEditor
        defaultValue="hello"
        // happy-dom canvases cannot draw the overview ruler or minimap.
        options={{ overviewRulerLanes: 0, minimap: { enabled: false }, ...options }}
        onMount={(editor) => mounted.resolve(editor)}
      />
    )
  })
  const editor = await mounted.promise
  await act(async () => editor.focus())
  return editor
}

it('takes Windows editor input through the textarea even where EditContext exists', async () => {
  const editor = await mountEditor()

  expect(editor.getOption(monaco.editor.EditorOption.effectiveEditContext)).toBe(false)
  expect(document.activeElement?.matches('textarea.inputarea')).toBe(true)
})

it('marks a read-only Windows editor input readonly so text-entry paths refuse it', async () => {
  await mountEditor({ readOnly: true })

  expect(document.activeElement?.matches('textarea.inputarea[readonly]')).toBe(true)
})

// Control: proves this harness would observe EditContext input if the default were missing.
it('still uses EditContext for a surface that opts into it explicitly', async () => {
  const editor = await mountEditor({ editContext: true })

  expect(editor.getOption(monaco.editor.EditorOption.effectiveEditContext)).toBe(true)
  expect(document.activeElement?.matches('textarea.inputarea')).toBe(false)
})
