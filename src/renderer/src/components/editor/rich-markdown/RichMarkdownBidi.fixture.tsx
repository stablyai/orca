// Mixed Persian/English documents: the markdown viewer and rich editor lay each block out in its own direction.
import { useMemo } from 'react'
import { EditorContent, useEditor } from '@tiptap/react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { MarkdownPreviewBody } from '../markdown-preview/render-tree/MarkdownPreviewBody'
import { createRichMarkdownEditorCodec } from './document/rich-markdown-source-transport'
import { encodeRawMarkdownHtmlForRichEditor } from './raw-source/raw-markdown-html'
import { createRichMarkdownExtensions } from './schema/rich-markdown-extensions'

const DOCUMENT = `# راهنمای Orca برای توسعه‌دهندگان

Orca یک IDE چندعاملی است که روی Linux، macOS و Windows اجرا می‌شود.

This paragraph is English with one Persian word: سلام.

## نصب

1. مخزن را با \`git clone\` بگیرید.
2. دستور pnpm install --frozen-lockfile را اجرا کنید.
3. Run \`pnpm dev\` to start.

- [ ] بررسی فایل ~/.orca/config.json
- [x] Update the README

> نکته: نسخه‌ی Node.js باید 22 یا بالاتر باشد (ببینید https://nodejs.org).

| کلید | مقدار |
| --- | --- |
| theme | تیره |
| زبان | fa-IR |

\`\`\`bash
# نصب وابستگی‌ها
pnpm install
\`\`\`
`

const WIDTH = 720

function RichEditorPreview(): React.JSX.Element {
  const codec = useMemo(() => createRichMarkdownEditorCodec(), [])
  const extensions = useMemo(() => createRichMarkdownExtensions({ codec }), [codec])
  const editor = useEditor({
    extensions,
    content: encodeRawMarkdownHtmlForRichEditor(DOCUMENT, codec),
    contentType: 'markdown',
    editorProps: { attributes: { class: 'rich-markdown-editor' } }
  })
  return (
    <div className="rich-markdown-editor-shell">
      <EditorContent editor={editor} />
    </div>
  )
}

export const viewer = defineFixture({
  width: WIDTH,
  render: () => (
    <div className="markdown-preview markdown-dark">
      <div className="markdown-body">
        <MarkdownPreviewBody content={DOCUMENT} components={{}} />
      </div>
    </div>
  )
})

export const editor = defineFixture({
  width: WIDTH,
  render: () => <RichEditorPreview />
})
