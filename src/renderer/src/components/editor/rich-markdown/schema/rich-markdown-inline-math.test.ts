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
  // A `$` after a separator starts the next shell variable; math before a name ends on a term.
  [
    [
      'export PATH="$HOME/.local/bin:$PATH"',
      'cp "$SRC" "$DST"',
      'exec "$BIN" "$@"',
      'curl http://$HOST:$PORT/health',
      'ssh $USER@$HOST',
      'tar xf $NAME-$VERSION.tar.gz',
      '${REGISTRY}/${IMAGE}',
      '${IMAGE}:v${TAG}',
      '${{ github.ref_name }}-${{ github.sha }}'
    ].join('\n\n'),
    []
  ],
  [
    String.raw`$x-$coordinate, $\ell_1-$norm, $f'$s, $Na^+$ions, $5\,$kg, a$<$b, $\{$c`,
    ['x-', String.raw`\ell_1-`, "f'", 'Na^+', String.raw`5\,`, '<', String.raw`\{`]
  ],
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
