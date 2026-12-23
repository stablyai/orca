import { Editor } from '@tiptap/core'
import { expect, it } from 'vitest'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { encodeRawMarkdownHtmlForRichEditor } from '../raw-source/raw-markdown-html'
import { createRichMarkdownExtensions } from './rich-markdown-extensions'

function openAndSave(source: string): { math: string[]; saved: string } {
  const codec = createRichMarkdownEditorCodec()
  const editor = new Editor({
    element: null,
    extensions: createRichMarkdownExtensions({ codec }),
    content: encodeRawMarkdownHtmlForRichEditor(source, codec),
    contentType: 'markdown'
  })
  try {
    const math: string[] = []
    editor.state.doc.descendants((node) => {
      if (node.type.name === 'inlineMath') {
        math.push(node.attrs.latex)
      }
    })
    return { math, saved: editor.getMarkdown() }
  } finally {
    editor.destroy()
  }
}

// Inline math follows chat's single-dollar rule, and what opens must serialize back byte for byte.
it.each<[source: string, math: string[]]>([
  ['The storm caused $70 billion in damage, and the radio cost $300 at retail.', []],
  ['It costs $5 and $x = 2$', ['x = 2']],
  ['$HOME and $PATH', []],
  ['$ x$ and $x $', []],
  ['Spend $5 on `code` and $10', []],
  ['$$x$ rest', []],
  [String.raw`$\$5 + \$3$`, [String.raw`\$5 + \$3`]],
  ['Sum ($x^2$), then $E = mc^2$.', ['x^2', 'E = mc^2']],
  [
    String.raw`max KKT $4.3 \times 10^{-8}$ mol/L, genuine ~$180/t upside`,
    [String.raw`4.3 \times 10^{-8}`]
  ],
  [
    'Ví dụ: đơn 100$, khách trả toàn bộ bằng thẻ, không dùng credit. Admin tạo credit memo hoàn 100$.',
    []
  ],
  [String.raw`3$\pi$, 4$\pi$`, [String.raw`\pi`, String.raw`\pi`]]
])('%j', (source, math) => {
  expect(openAndSave(source)).toEqual({ math, saved: source })
})

// A `$$` that opens no formula is text, so it must not start a new line in the saved paragraph.
it.each([
  'The shell expands $$ to its own PID.',
  'kill $$; echo done\n\nThen wait for $$ to exit.',
  '> the PID is $$ here',
  'first line\nPID $$ on the second'
])('keeps a lone $$ inside its line: %j', (source) => {
  expect(openAndSave(source).saved).toBe(source)
})

it('still reads display math after prose', () => {
  expect(openAndSave('Energy:\n$$\nE = mc^2\n$$').saved).toBe('Energy:\n\n$$\nE = mc^2\n$$')
  expect(openAndSave('Rows:\n  $$\na\n\nb\n  $$').saved).toBe('Rows:\n\n$$\na\n\nb\n$$')
  expect(openAndSave('  $$\na\n\nb\n  $$').saved).toBe('$$\na\n\nb\n$$')
  expect(openAndSave('Energy $$E = mc^2$$').saved).toBe('Energy \n\n$$\nE = mc^2\n$$')
})

it.each([
  'Use `$$...$$` for display math.',
  '`$$x$$` starts the line',
  'Both `$$a$$` and `$$b$$` are code',
  'Inside `$$` or as $$ it is the PID'
])('keeps $$ in inline code inside its paragraph: %j', (source) => {
  expect(openAndSave(source)).toEqual({ math: [], saved: source })
})

it('still reads display math after inline code', () => {
  expect(openAndSave('`code` then $$E = mc^2$$').saved).toBe('`code` then \n\n$$\nE = mc^2\n$$')
  // Backticks in different paragraphs pair with nothing.
  expect(openAndSave('it`s\n\nEnergy $$a$$\n\nisn`t').saved).toBe(
    'it`s\n\nEnergy \n\n$$\na\n$$\n\nisn`t'
  )
})
