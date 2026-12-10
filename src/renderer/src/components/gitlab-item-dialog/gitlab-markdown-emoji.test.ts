import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { visitParents } from 'unist-util-visit-parents'
import { describe, expect, it } from 'vitest'
import { remarkGitLabEmojiShortcodes } from './gitlab-markdown-emoji'

function transformedValues(markdown: string): string[] {
  const processor = unified().use(remarkParse).use(remarkGitLabEmojiShortcodes)
  const tree = processor.parse(markdown)
  processor.runSync(tree)
  const values: string[] = []
  visitParents(tree, (node) => {
    if (node.type === 'text' || node.type === 'inlineCode' || node.type === 'code') {
      values.push(node.value)
    }
  })
  return values
}

describe('remarkGitLabEmojiShortcodes', () => {
  it('replaces known shortcodes in text and leaves code, unknown names and times alone', () => {
    expect(
      transformedValues(
        'Ready :white_check_mark: :tada::+1: at 10:30:45 :not_an_emoji: `:tada:`\n\n```\n:tada:\n```'
      )
    ).toEqual(['Ready ✅ 🎉👍 at 10:30:45 :not_an_emoji: ', ':tada:', ':tada:'])
  })
})
