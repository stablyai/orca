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
  ['Use cp "$SRC" "$DST" on $USER@$HOST:$PORT for ~$n$ files.', ['n']],
  // CJK text runs into the next variable or price without a space.
  ['把$name改成$title，再检查“$user”和“$pass”。変数${name}を${title}に。$user와$pass를 확인', []],
  ['每月100$到200$左右。', []],
  ['共$n$个，速度$v$等于$距离/时间$。每月$5，公式$x+1$', ['n', 'v', '距离/时间', 'x+1']],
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
  // The closing `$$` of a formula opened after prose must not open one over the next heading.
  expect(
    openAndSave('First: $$\nx = 1\n\ny = 2\n$$\n\nLong prose.\n\n## Heading\n\n$$\nz\n$$\n\nEnd.')
      .saved
  ).toBe('First: \n\n$$\nx = 1\n\ny = 2\n$$\n\nLong prose.\n\n## Heading\n\n$$\nz\n$$\n\nEnd.')
  expect(openAndSave('Eq: $$\n\na*b*c = \\{x\\} \\\\ \\, y_1\n\n$$').saved).toBe(
    'Eq: \n\n$$\na*b*c = \\{x\\} \\\\ \\, y_1\n$$'
  )
  expect(openAndSave('Eq: $$\nx\n\ny\n$$.\n\n## H\n\n$$\nz\n$$').saved).toBe(
    'Eq: \n\n$$\nx\n\ny\n$$\n\n.\n\n## H\n\n$$\nz\n$$'
  )
  expect(openAndSave('The set is $$f = \\{a\\} \\, b\n\ng = 2$$ as shown.').saved).toBe(
    'The set is \n\n$$\nf = \\{a\\} \\, b\n\ng = 2\n$$\n\n as shown.'
  )
  // Backticks around a formula on its own lines are quote marks.
  expect(openAndSave("The ``set'' is\n$$\nx = 1\ny = 2\n$$\nand the ``ring'' is not.").saved).toBe(
    "The ``set'' is\n\n$$\nx = 1\ny = 2\n$$\n\nand the ``ring'' is not."
  )
  expect(
    openAndSave('Let A`` be $$\nx = 1\n$$\nand B`` the rest.\n\n## H\n\n$$\nz\n$$\n\nEnd.').saved
  ).toBe('Let A`` be \n\n$$\nx = 1\n$$\n\nand B`` the rest.\n\n## H\n\n$$\nz\n$$\n\nEnd.')
  expect(openAndSave('The value $x$$$\ny\n$$\n\n## H\n\n$$\nz\n$$').saved).toBe(
    'The value $x$\n\n$$\ny\n$$\n\n## H\n\n$$\nz\n$$'
  )
  // A saved `$$` line above the formula would reopen as an empty formula.
  expect(openAndSave('$$$$\nx\n$$').saved).toBe('$\n$\n\n$$\nx\n$$')
})

it.each([
  'Use `$$...$$` for display math.',
  '`$$x$$` starts the line',
  'Both `$$a$$` and `$$b$$` are code',
  'Inside `$$` or as $$ it is the PID',
  'The PID is $$, written `$$` in scripts',
  'Use $$ or `$HOME` and then $$ again'
])('keeps $$ in inline code inside its paragraph: %j', (source) => {
  expect(openAndSave(source)).toEqual({ math: [], saved: source })
})

it('still reads display math after inline code', () => {
  expect(openAndSave('`code` then $$E = mc^2$$').saved).toBe('`code` then \n\n$$\nE = mc^2\n$$')
  expect(openAndSave("A $$\\text{``a''}$$ and $$\\text{``b''}$$").saved).toBe(
    "A \n\n$$\n\\text{``a''}\n$$\n\n and \n\n$$\n\\text{``b''}\n$$"
  )
  // Backticks in different paragraphs pair with nothing.
  expect(openAndSave('it`s\n\nEnergy $$a$$\n\nisn`t').saved).toBe(
    'it`s\n\nEnergy \n\n$$\na\n$$\n\nisn`t'
  )
})

it('saves a formula typed into a note as typed, and escapes only the text around it', () => {
  const editor = new Editor({
    element: null,
    extensions: createRichMarkdownExtensions({
      codec: createRichMarkdownEditorCodec(),
      hidesIndentation: true
    }),
    content: '',
    contentType: 'markdown'
  })
  const typed = String.raw`*Given* $x_1$, $\frac{a^*}{b}$ and $a<b + c$ or $d>e$, it costs $5_a, not $6_b.`
  editor.view.dispatch(editor.state.tr.insertText(typed))
  expect(editor.getMarkdown()).toBe(
    String.raw`\*Given\* $x_1$, $\frac{a^*}{b}$ and $a&lt;b + c$ or $d>e$, it costs $5\_a, not $6\_b.`
  )
  editor.destroy()
})

// Two `$` in a row read as display math, so a bare `*` beside them would reopen as italic.
it.each([
  ['after a formula', 2, '$a*b*c$ and $d*e*f$', String.raw`$x$$a\*b\*c$ and $d*e*f$`],
  ['before a formula', 1, '$d*e*f$ and $a*b*c$', String.raw`$d*e*f$ and $a\*b\*c$$x$`],
  ['before another typed one', 2, ' $a*b*c$$y$', String.raw`$x$ $a\*b\*c$$y$`]
])('keeps the stars of a formula typed right %s', (_, position, typed, saved) => {
  const editor = new Editor({
    element: null,
    extensions: createRichMarkdownExtensions({
      codec: createRichMarkdownEditorCodec(),
      hidesIndentation: true
    }),
    content: '$x$',
    contentType: 'markdown'
  })
  editor.view.dispatch(editor.state.tr.insertText(typed, position))
  expect(editor.getMarkdown()).toBe(saved)
  editor.commands.setContent(saved, { contentType: 'markdown' })
  expect(editor.getText()).toContain('$a*b*c')
  editor.destroy()
})
