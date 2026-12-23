// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Editor } from '@tiptap/core'
import { encodeRawMarkdownHtmlForRichEditor } from '../raw-source/raw-markdown-html'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'

const HEADING_TOGGLES = [
  '<details class="orca-details" data-orca-toggle="heading-2">',
  '<summary>Outer section</summary>',
  '',
  'Outer body.',
  '',
  '<details class="orca-details" data-orca-toggle="heading-3">',
  '<summary>Inner section</summary>',
  '',
  'Inner body.',
  '',
  '</details>',
  '',
  '</details>'
].join('\n')

const codec = createRichMarkdownEditorCodec()
let editor: Editor | null = null

afterEach(() => {
  vi.useRealTimers()
  editor?.destroy()
  editor = null
  document.body.replaceChildren()
})

function mountEditor(markdown: string): { editor: Editor; root: HTMLElement } {
  const root = document.createElement('div')
  document.body.append(root)
  editor = new Editor({
    element: root,
    extensions: createRichMarkdownExtensions({ codec }),
    content: encodeRawMarkdownHtmlForRichEditor(markdown, codec, { htmlSuperscriptLinks: true }),
    contentType: 'markdown'
  })
  return { editor, root }
}

function renderedToggleVariants(root: HTMLElement): (string | null)[] {
  return [...root.querySelectorAll('[data-type="details"]')].map((element) =>
    element.getAttribute('data-orca-toggle')
  )
}

function reloadContent(editor: Editor, markdown: string): void {
  editor.commands.setContent(
    encodeRawMarkdownHtmlForRichEditor(markdown, codec, { htmlSuperscriptLinks: true }),
    { contentType: 'markdown', emitUpdate: false }
  )
}

function clickToggle(root: HTMLElement, index: number): void {
  const buttons = root.querySelectorAll<HTMLButtonElement>('[data-type="details"] > button')
  buttons[index].click()
}

describe('rich markdown details node view', () => {
  it('keeps the heading variant when a toggle is opened or closed', () => {
    // Upstream's toggle rewrites the node with only `open`, which dropped data-orca-toggle on save.
    const { editor, root } = mountEditor(HEADING_TOGGLES)

    const outer = root.querySelector('[data-type="details"]')
    clickToggle(root, 0)
    expect(editor.getMarkdown()).toContain(
      '<details class="orca-details" data-orca-toggle="heading-2" open>'
    )
    expect(outer?.classList.contains('is-open')).toBe(true)

    clickToggle(root, 0)
    expect(outer?.classList.contains('is-open')).toBe(false)
    expect(editor.getMarkdown()).toBe(HEADING_TOGGLES)
    expect(renderedToggleVariants(root)).toEqual(['heading-2', 'heading-3'])
  })

  it('updates heading sizes when reloaded content changes only the variant', () => {
    const { editor, root } = mountEditor(HEADING_TOGGLES)
    const withoutVariants = HEADING_TOGGLES.replace(/ data-orca-toggle="heading-\d"/g, '')

    reloadContent(editor, withoutVariants)

    expect(editor.getMarkdown()).toBe(withoutVariants)
    expect(renderedToggleVariants(root)).toEqual([null, null])
  })

  it('keeps an open toggle open when reloaded content changes only its variant', () => {
    // Upstream opens a newly created view on a timer, so flush timers after mount and reload.
    vi.useFakeTimers()
    const openToggle = HEADING_TOGGLES.replace(
      'data-orca-toggle="heading-2">',
      'data-orca-toggle="heading-2" open>'
    )
    const { editor, root } = mountEditor(openToggle)
    vi.runAllTimers()
    const outer = root.querySelector('[data-type="details"]')
    const outerContent = outer?.querySelector(':scope > div > [data-type="detailsContent"]')
    expect(outer?.classList.contains('is-open')).toBe(true)
    expect(outerContent?.hasAttribute('hidden')).toBe(false)

    reloadContent(editor, openToggle.replace('data-orca-toggle="heading-2" ', ''))
    vi.runAllTimers()

    const reloadedOuter = root.querySelector('[data-type="details"]')
    expect(renderedToggleVariants(root)).toEqual([null, 'heading-3'])
    expect(reloadedOuter?.classList.contains('is-open')).toBe(true)
    expect(outerContent?.hasAttribute('hidden')).toBe(false)
    expect(reloadedOuter).toBe(outer)
  })
})
