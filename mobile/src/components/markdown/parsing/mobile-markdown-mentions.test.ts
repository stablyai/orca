import { expect, it } from 'vitest'
import { parseMobileMarkdownTree } from './mobile-markdown-tree'
import { showMobileMarkdownSlackMentionTokens } from './mobile-markdown-mentions'

it('draws Slack tokens in details summaries, nested ones included', () => {
  const root = parseMobileMarkdownTree(
    '- <details><summary>Ping <!here> and <@U01ABC></summary>\n\n  > <details><summary><@U01ABC> `<@U01ABC>`</summary>Body</details>\n\n  </details>',
    false,
    true
  )
  showMobileMarkdownSlackMentionTokens(root, new Map([['U01ABC', 'Alice Asker']]))
  const summaries: unknown[] = []
  const collect = (node: object): void => {
    if ('summary' in node) {
      summaries.push(node.summary)
    }
    if ('children' in node && Array.isArray(node.children)) {
      node.children.forEach(collect)
    }
  }
  collect(root)
  expect(summaries).toEqual([
    [
      { type: 'text', value: 'Ping ' },
      { type: 'mention', value: '@here' },
      { type: 'text', value: ' and ' },
      { type: 'mention', value: '@Alice Asker' }
    ],
    [
      { type: 'mention', value: '@Alice Asker' },
      { type: 'text', value: ' ' },
      { type: 'inlineCode', value: '<@U01ABC>' }
    ]
  ])
})
