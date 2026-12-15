import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { expect, it } from 'vitest'
import { splitMarkdownTopLevelBlocks } from './markdown-top-level-blocks'

const parser = unified().use(remarkParse)

// #70286 retried a tail parse on every append even after finding a nested block.
it.each([
  ['nested list', '- Plan\n- Build\n- Verify\n  - Run', 0],
  ['open fence', '- Plan\n- Build\n- Verify\n  ```sh\n  run', 0],
  ['nested penultimate item', '- Plan\n- Build\n  - Compile\n- Verify', 0],
  ['closed empty marker', '- Plan\n- -\n- Verify', 0],
  ['plain list', '- Plan\n- Build\n- Verify', '- Plan\n'.length],
  ['partial marker', '- Plan\n- Build\n- -', '- Plan\n'.length]
])('parses only the necessary input once when extending a %s', (_, source, start) => {
  const previous = splitMarkdownTopLevelBlocks(source, null, false, (text) => parser.parse(text))
  const inputs: string[] = []
  const next = `${source}a`
  splitMarkdownTopLevelBlocks(next, previous, false, (text) => {
    inputs.push(text)
    return parser.parse(text)
  })
  expect(inputs).toEqual([next.slice(start)])
})
