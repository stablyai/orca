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
