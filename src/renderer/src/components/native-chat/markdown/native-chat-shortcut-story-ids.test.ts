import { describe, expect, it } from 'vitest'
import { linkifyStoryIds, type MarkdownNode } from './native-chat-shortcut-story-ids'

const text = (value: string): MarkdownNode => ({ type: 'text', value })
const html = (value: string): MarkdownNode => ({ type: 'html', value })

function linkified(children: MarkdownNode[]): boolean[] {
  const tree: MarkdownNode = { type: 'paragraph', children }
  linkifyStoryIds(tree)
  return (tree.children ?? []).map((child) => child.data?.hName === 'span')
}

describe('linkifyStoryIds', () => {
  it('links ids in prose but not inside inline raw HTML links or code', () => {
    expect(linkified([text('see SC-123')])).toEqual([false, true])
    expect(linkified([html('<a href="https://x.test">'), text('SC-123'), html('</a>')])).toEqual([
      false,
      false,
      false
    ])
    expect(linkified([html('<code>'), text('SC-123'), html('</code>'), text(' SC-9')])).toEqual([
      false,
      false,
      false,
      false,
      true
    ])
  })

  it('leaves ids inside formatting nested in a raw HTML link alone', () => {
    const strong: MarkdownNode = { type: 'strong', children: [text('SC-123')] }
    const tree: MarkdownNode = {
      type: 'paragraph',
      children: [html('<a href="https://x.test">'), strong, html('</a>')]
    }
    linkifyStoryIds(tree)
    expect(strong.children).toEqual([text('SC-123')])
  })

  it('does not treat custom tags that merely start with a or code as links', () => {
    expect(linkified([html('<a-widget>'), text('x'), html('</a-widget>'), text(' SC-9')])).toEqual([
      false,
      false,
      false,
      false,
      true
    ])
  })

  it('treats an open tag with only whitespace after the name as an open link', () => {
    expect(linkified([html('<a >'), text('SC-1'), html('</a >')])).toEqual([false, false, false])
  })
})
