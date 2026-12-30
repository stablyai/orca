import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { visit } from 'unist-util-visit'
import { expect, it } from 'vitest'
import {
  createClosingFenceCheck,
  MARKDOWN_CLOSING_FENCE,
  remarkMarkdownClosingFence
} from './comment-markdown-code-fence'

const parser = unified().use(remarkParse).use(remarkMarkdownClosingFence)

function confirmed(authored: string, drawn = authored, settled = false): boolean[] {
  const result: boolean[] = []
  const isConfirmed = createClosingFenceCheck(authored, drawn, settled)
  visit(parser.parse(drawn), 'code', (node) => {
    result.push(
      node.data?.hProperties?.[MARKDOWN_CLOSING_FENCE] === 'true' && isConfirmed(node.position)
    )
  })
  return result
}

it('requires an authored shell fence before a command can be run', () => {
  const open = '```powershell\nGet-Location'
  const closed = `${open}\n\`\`\``
  expect(confirmed(closed, closed, true)).toEqual([true])
  expect(confirmed(closed)).toEqual([false])
  expect(confirmed(`${closed}\n`)).toEqual([true])
  expect(confirmed(open, open, true)).toEqual([false])
  expect(confirmed(open, `${closed}\n`)).toEqual([false])
})
