// @vitest-environment happy-dom
import { Editor } from '@tiptap/react'
import { afterEach, describe, expect, it } from 'vitest'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { setRichMarkdownImageResolverContext } from './rich-markdown-image-context'

const editors: Editor[] = []
const source = 'https://uploads.linear.app/workspace/image'

function createEditor() {
  const codec = createRichMarkdownEditorCodec()
  const editor = new Editor({
    extensions: createRichMarkdownExtensions({ codec }),
    content: `Before\n\n![Screenshot](${source})\n\nAfter`,
    contentType: 'markdown'
  })
  document.body.append(editor.view.dom)
  editors.push(editor)
  return editor
}

afterEach(() => {
  editors.splice(0).forEach((editor) => editor.destroy())
  document.body.replaceChildren()
})

describe('signed images in rich Markdown', () => {
  it('displays signed URLs while edits and serialization retain the source URL', () => {
    const editor = createEditor()
    const signed = `${source}?signature=temporary`
    setRichMarkdownImageResolverContext(editor, { filePath: '', imageUrls: { [source]: signed } })
    // ProseMirror puts a separator image before this one in Safari, which happy-dom reports to be.
    const image = editor.view.dom.querySelector<HTMLImageElement>('img:not(.ProseMirror-separator)')
    expect(image?.src).toBe(signed)
    editor.commands.insertContentAt(1, 'Edited ')
    expect(editor.getMarkdown()).toContain(`![Screenshot](${source})`)
    expect(editor.getMarkdown()).toContain('Edited Before')
    expect(editor.getMarkdown()).not.toContain('signature')
    expect(editor.getHTML()).not.toContain('signature')
  })
})
