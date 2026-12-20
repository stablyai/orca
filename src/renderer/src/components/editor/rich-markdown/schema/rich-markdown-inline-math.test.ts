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
    'Updated [users.$userId.tsx:42](file:///Users/dev/my-app/src/routes/_authenticated/users.$userId.tsx#L42).',
    []
  ],
  ['Updated src/routes/users.$userId.tsx and src/routes/posts.$postId.tsx.', []],
  ['$x$ and users.$userId.tsx', ['x']]
])('%j', (source, math) => {
  expect(openAndSave(source)).toEqual({ math, saved: source })
})
