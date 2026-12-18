import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { visit } from 'unist-util-visit'
import { expect, it } from 'vitest'
import { MARKDOWN_REMARK_PLUGINS } from './markdown-preview-plugins'

const preview = unified().use(remarkParse).use(MARKDOWN_REMARK_PLUGINS)

function math(source: string): string[] {
  const found: string[] = []
  visit(preview.runSync(preview.parse(source)), (node) => {
    if (
      (node.type === 'inlineMath' || node.type === 'math') &&
      'value' in node &&
      typeof node.value === 'string'
    ) {
      found.push(node.value)
    }
  })
  return found
}

// Single dollars follow chat's rule, so prices stay prose; `$$` stays remark-math's.
it.each<[source: string, math: string[]]>([
  ['The storm caused $70 billion in damage, and the radio cost $300 at retail.', []],
  ['It costs **$5** and $x = 2$', ['x = 2']],
  ['$HOME and $PATH', []],
  [String.raw`$\$5 + \$3$`, [String.raw`\$5 + \$3`]],
  ['Inline $$a$$ and $b$, then\n\n$$\nc\n$$', ['a', 'b', 'c']]
])('%j', (source, expected) => {
  expect(math(source)).toEqual(expected)
})
