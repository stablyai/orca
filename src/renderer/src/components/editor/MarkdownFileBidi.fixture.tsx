import { useMemo, useRef } from 'react'
import { EditorContent, useEditor } from '@tiptap/react'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { createRichMarkdownExtensions } from './rich-markdown/schema/rich-markdown-extensions'
import { createRichMarkdownEditorCodec } from './rich-markdown/document/rich-markdown-source-transport'
import { MarkdownPreviewBody } from './markdown-preview/render-tree/MarkdownPreviewBody'
import {
  parseMarkdownPreviewDocument,
  renderMarkdownPreviewBlock
} from './markdown-preview/document-worker/markdown-preview-document-tree'
import { renderMarkdownPreviewTree } from './markdown-preview/render-tree/markdown-preview-render-tree'

const DOCUMENT = [
  '# Q1 — گزارش فارسی',
  'Q1 — English starts this paragraph; حتی یک کلمهٔ فارسی جهت بند را عوض می‌کند.',
  'English stays on the left. Version ۱۲۳.',
  'Run `echo "فارسی"` in the terminal.',
  'English with a [راهنمای فارسی](https://example.com/help) follows Persian direction.',
  '| Number | بخش | Description |\n| --- | --- | --- |\n| 1 | فارسی | Note: یک کلمه |\n| 2 | English | English description |',
  '- English item\n- Q2 — مورد فارسی\n- `echo "فارسی"` command',
  '> English begins this quotation; ادامهٔ فارسی.',
  '```sh\necho "فارسی"\nprintf "%s" /tmp/example.md\n```'
].join('\n\n')
const MIXED_EDIT = 'English starts; فارسی arrives later.'
const ENGLISH_EDIT = 'English stays left after removing the Persian word.'
const PREVIEW_DOCUMENT = `${DOCUMENT}\n\n<p>English HTML paragraph; یک واژهٔ فارسی.</p>`

function MarkdownFile(): React.JSX.Element {
  const codec = useMemo(() => createRichMarkdownEditorCodec(), [])
  const extensions = useMemo(() => createRichMarkdownExtensions({ codec }), [codec])
  const edit = useRef(0)
  const original = useRef<string | null>(null)
  const editor = useEditor({
    extensions,
    content: DOCUMENT,
    contentType: 'markdown',
    immediatelyRender: false,
    editorProps: { attributes: { class: 'rich-markdown-editor' } }
  })
  const workerBlocks = useMemo(() => {
    const { tree } = parseMarkdownPreviewDocument(PREVIEW_DOCUMENT)
    return tree.children.map((node, index) => renderMarkdownPreviewBlock(node, index))
  }, [])
  return (
    <div className="space-y-4 bg-editor-surface p-4 text-foreground">
      <section data-bidi-file-editor>
        <EditorContent editor={editor} />
        <button
          data-bidi-file-edit
          onClick={() => {
            if (!editor) {
              return
            }
            const before = editor.getMarkdown()
            original.current ??= before
            const content = [MIXED_EDIT, ENGLISH_EDIT, DOCUMENT][edit.current % 3]
            edit.current += 1
            editor.commands.setContent(content, { contentType: 'markdown' })
            const after = editor.getMarkdown()
            if (after.includes('data-prose-direction') || after.includes('dir=')) {
              throw new Error('Presentation direction leaked into saved Markdown')
            }
            const expected = content === DOCUMENT ? original.current : content
            if (after.trimEnd() !== expected.trimEnd()) {
              throw new Error('Presentation changed the serialized Markdown')
            }
          }}
        >
          Cycle paragraph edits
        </button>
      </section>
      <section className="markdown-body" data-bidi-file-preview>
        <MarkdownPreviewBody content={PREVIEW_DOCUMENT} components={{}} />
      </section>
      <section className="markdown-body" data-bidi-file-worker>
        {workerBlocks.map((block) => (
          <div key={block.index}>{renderMarkdownPreviewTree(block.tree, {})}</div>
        ))}
      </section>
    </div>
  )
}

function assertAligned(element: Element, direction: 'rtl' | 'ltr'): void {
  const range = document.createRange()
  range.selectNodeContents(element)
  const rects = Array.from(range.getClientRects()).filter((rect) => rect.width && rect.height)
  if (!rects.length) {
    throw new Error('Expected prose to be rendered with layout rectangles')
  }
  const bottom = Math.max(...rects.map((rect) => rect.bottom))
  const line = rects.filter((rect) => Math.abs(rect.bottom - bottom) < 2)
  const box = element.getBoundingClientRect()
  const style = getComputedStyle(element)
  const gap =
    direction === 'rtl'
      ? box.right -
        Math.max(...line.map((rect) => rect.right)) -
        Number.parseFloat(style.paddingRight) -
        Number.parseFloat(style.borderRightWidth)
      : Math.min(...line.map((rect) => rect.left)) -
        box.left -
        Number.parseFloat(style.paddingLeft) -
        Number.parseFloat(style.borderLeftWidth)
  if (Math.abs(gap) > 3) {
    throw new Error(`Expected ${direction} alignment: ${element.textContent}; gap=${gap}`)
  }
}

async function verifyFile(frame: HTMLElement): Promise<void> {
  for (const selector of [
    '[data-bidi-file-editor]',
    '[data-bidi-file-preview]',
    '[data-bidi-file-worker]'
  ]) {
    const surface = frame.querySelector(selector)!
    const paragraphs = surface.querySelectorAll('p[data-prose-direction]')
    if (paragraphs.length < 5) {
      throw new Error('Missing file prose')
    }
    // Why by text: the editor marks only right-to-left blocks, so positions in the marked list differ per surface.
    ;(
      [
        ['Q1 — English', 'rtl'],
        ['English stays', 'ltr'],
        ['Run ', 'ltr'],
        ['English with a', 'ltr']
      ] as const
    ).forEach(([start, dir]) => {
      const p = [...surface.querySelectorAll('p')].find((el) => el.textContent?.startsWith(start))
      if (!p) {
        throw new Error(`Missing file paragraph: ${start}`)
      }
      assertAligned(p, dir)
    })
    assertAligned(surface.querySelector('h1')!, 'rtl')
    const cells = surface.querySelectorAll('td')
    ;(['ltr', 'rtl', 'rtl', 'ltr', 'ltr', 'ltr'] as const).forEach((dir, index) =>
      assertAligned(cells[index], dir)
    )
    surface.querySelectorAll('code, pre').forEach((code) => {
      if (getComputedStyle(code).direction !== 'ltr') {
        throw new Error('File code must stay LTR')
      }
    })
    const items = surface.querySelectorAll('li')
    ;(['ltr', 'rtl', 'ltr'] as const).forEach((dir, index) => {
      if (getComputedStyle(items[index]).direction !== dir) {
        throw new Error('Wrong file list marker direction')
      }
    })
  }
  const button = frame.querySelector<HTMLButtonElement>('[data-bidi-file-edit]')!
  for (const dir of ['rtl', 'ltr'] as const) {
    button.click()
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    assertAligned(frame.querySelector('[data-bidi-file-editor] p')!, dir)
  }
  button.click()
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
}

export const narrow = defineFixture({
  width: 480,
  render: () => <MarkdownFile />,
  interact: verifyFile
})
export const wide = defineFixture({
  width: 900,
  render: () => <MarkdownFile />,
  interact: verifyFile
})
