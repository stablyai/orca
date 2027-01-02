import { Editor } from '@tiptap/core'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import CommentMarkdown from '@/components/comment-markdown/CommentMarkdown'
import { createRichMarkdownEditorCodec } from '@/components/editor/rich-markdown/document/rich-markdown-source-transport'
import { encodeRawMarkdownHtmlForRichEditor } from '@/components/editor/rich-markdown/raw-source/raw-markdown-html'
import { createRichMarkdownExtensions } from '@/components/editor/rich-markdown/schema/rich-markdown-extensions'
import { withLinearCollapsibleSections } from './linear-collapsible-section-extension'
import { linearCommentMarkdown } from './linear-comment-markdown'

// The shape Linear's API returns: blank lines around the title, the body and the closing marker.
const NESTED = [
  'Before',
  '+++ Steps for `main` in **CI**',
  'Open the app',
  '- one\n- two',
  '+++ Log',
  '```\n+++ not a title\n+++\n```',
  '+++',
  '+++',
  'After'
].join('\n\n')

function commentHtml(content: string): string {
  return renderToStaticMarkup(
    <CommentMarkdown content={content} extension={linearCommentMarkdown} />
  ).replace(/ (?:class|dir)="[^"]*"/g, '')
}

function openDescription(content: string): Editor {
  const codec = createRichMarkdownEditorCodec()
  return new Editor({
    element: null,
    extensions: withLinearCollapsibleSections(createRichMarkdownExtensions({ codec })),
    content: encodeRawMarkdownHtmlForRichEditor(content, codec),
    contentType: 'markdown'
  })
}

function outline(editor: Editor): string[] {
  const lines: string[] = []
  editor.state.doc.descendants((node, _pos, parent) => {
    if (node.isTextblock) {
      lines.push(`${parent?.type.name}/${node.type.name}: ${node.textContent}`)
    }
  })
  return lines
}

describe('Linear comments', () => {
  it('folds collapsible sections, nested ones included', () => {
    const html = commentHtml(NESTED)
    expect(html.match(/<details>/g)).toHaveLength(2)
    expect(html).toMatch(/<summary>Steps for <code>main<\/code> in <strong>CI<\/strong><\/summary>/)
    expect(html).toMatch(/<summary>Log<\/summary>[^]*\+\+\+ not a title\n\+\+\+[^]*<\/details>/)
    expect(html).toMatch(/<\/details>\s*<\/details>\s*<span>After<\/span>/)
  })

  it('leaves unpaired markers as text', () => {
    const html = commentHtml('+++ No end\n\nbody\n\nC+++\n\n1 +++ 2')
    expect(html).not.toContain('<details>')
    expect(html).toContain('+++ No end')
  })
})

describe('Linear descriptions', () => {
  it('opens collapsible sections as toggles and saves them unchanged', () => {
    const editor = openDescription(NESTED)
    expect(outline(editor)).toEqual([
      'doc/paragraph: Before',
      'details/detailsSummary: Steps for main in CI',
      'detailsContent/paragraph: Open the app',
      'listItem/paragraph: one',
      'listItem/paragraph: two',
      'details/detailsSummary: Log',
      'detailsContent/codeBlock: +++ not a title\n+++',
      'doc/paragraph: After'
    ])
    expect(editor.getMarkdown()).toBe(NESTED)
    editor.destroy()
  })

  it('keeps the section when its text is edited', () => {
    const editor = openDescription('+++ Notes\n\nold\n\n+++')
    let end = 0
    editor.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === 'old') {
        end = pos + node.nodeSize
      }
    })
    editor.commands.insertContentAt(end, { type: 'text', text: ' text' })
    expect(editor.getMarkdown().trimEnd()).toBe('+++ Notes\n\nold text\n\n+++')
    editor.destroy()
  })

  it('saves HTML toggles in the form Linear can fold', () => {
    const editor = openDescription('<details>\n<summary>Logs</summary>\n\nbody\n\n</details>')
    expect(editor.getMarkdown().trimEnd()).toBe('+++ Logs\n\nbody\n\n+++')
    editor.destroy()
  })

  it.each([
    '- item\n\n  +++ Log\n\n  one **b**\n\n  two\n\n  +++\n- next',
    '- +++ Log\n\n  one\n\n  two\n\n  +++\n- next'
  ])('keeps the paragraphs of a section inside a list item: %j', (source) => {
    const editor = openDescription(source)
    expect(() => editor.state.doc.check()).not.toThrow()
    expect(outline(editor).map((line) => line.replace(/^.*: /, ''))).toEqual(
      expect.arrayContaining([expect.stringMatching(/^one( b)?$/), 'two'])
    )
    const saved = editor.getMarkdown()
    expect(saved).not.toContain('\\*')
    editor.destroy()
    const reopened = openDescription(saved)
    expect(reopened.getMarkdown()).toBe(saved)
    reopened.destroy()
  })

  it('keeps a blank line between a list item and the section below it', () => {
    const editor = openDescription('1. item\n\n   +++ Log\n\n   - a\n   - b\n\n   +++')
    expect(editor.getMarkdown()).toMatch(/^1\. item\n *\n {3}\+\+\+ Log\n *\n {3}- a/)
    editor.destroy()
  })

  it('leaves unpaired and mid-line markers as text', () => {
    const source = 'C+++ and more\n\n+++ No end\n\nbody'
    const editor = openDescription(source)
    expect(editor.getMarkdown()).toBe(source)
    editor.destroy()
  })
})
