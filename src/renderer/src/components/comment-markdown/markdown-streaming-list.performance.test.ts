import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { expect, it } from 'vitest'
import { remarkNativeChatListItemNumbers } from '../native-chat/markdown/native-chat-markdown-list-item-numbers'
import { splitMarkdownTopLevelBlocks } from './markdown-top-level-blocks'

const parser = unified().use(remarkParse)
const chatParser = unified().use(remarkParse).use(remarkNativeChatListItemNumbers)

// #70286 retried unsupported tails on every append. Parse once, skipping finished items when safe.
it.each([
  ['nested list', '- Plan\n- Build\n- Verify\n  - Run', '- Plan\n'.length],
  ['open fence', '- Plan\n- Build\n- Verify\n  ```sh\n  run', 0],
  ['fence opener', '- Plan\n- Build\n- Verify\n  ```s', 0],
  ['nested open fence', '- Plan\n- Build\n- Verify\n  - ```sh\n    run', 0],
  ['finished nested code', '- Plan\n- Build\n- Verify\n  -     run\n  - Check', 0],
  ['nested penultimate item', '- Plan\n- Build\n  - Compile\n- Verify', '- Plan\n'.length],
  ['finished sublist', '- Plan\n  - Read\n- Build\n- Verify', '- Plan\n  - Read\n'.length],
  ['wrapped item', '- Plan\n  ahead\n- Build\n- Verify', '- Plan\n  ahead\n'.length],
  ['closed empty marker', '- Plan\n- -\n- Verify', '- Plan\n'.length],
  ['plain list', '- Plan\n- Build\n- Verify', '- Plan\n'.length],
  ['partial marker', '- Plan\n- Build\n- -', '- Plan\n'.length],
  ['repeated number after nesting', '1. Plan\n   - Read\n2. Build\n2. Verify', 0, chatParser],
  [
    'numbered list',
    '1. Plan\n   - Read\n2. Build\n3. Verify',
    '1. Plan\n   - Read\n'.length,
    chatParser
  ]
])(
  'parses only the necessary input once when extending a %s',
  (_, source, start, using = parser) => {
    const previous = splitMarkdownTopLevelBlocks(source, null, false, (text) => using.parse(text))
    const inputs: string[] = []
    const next = `${source}a`
    splitMarkdownTopLevelBlocks(next, previous, false, (text) => {
      inputs.push(text)
      return using.parse(text)
    })
    expect(inputs).toEqual([next.slice(start)])
  }
)
