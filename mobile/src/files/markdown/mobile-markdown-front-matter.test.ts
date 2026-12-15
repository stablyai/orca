import { expect, it } from 'vitest'
import { parseMobileMarkdownTree } from '../../components/markdown/parsing/mobile-markdown-tree'
import { withFrontMatterAsCode } from './mobile-markdown-front-matter'

it.each([
  ['yaml', '---\nname: review\ndescription: Reviews a change\n---\n# Review\n'],
  ['toml', '+++\r\n# draft\r\ntitle = "Review"\r\n+++\r\n# Review\r\n'],
  ['toml', '+++\ndescription = """\n~~~~\n# notes\n"""\n+++\n# Review\n']
])('draws %s front matter as code, not as a heading', (lang, content) => {
  const { children } = parseMobileMarkdownTree(withFrontMatterAsCode(content), false)

  expect(children).toMatchObject([
    { type: 'code', lang },
    { type: 'heading', depth: 1, children: [{ type: 'text', value: 'Review' }] }
  ])
})
