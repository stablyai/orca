import type { Nodes } from 'mdast'
import { describe, expect, it } from 'vitest'
import { linkNativeChatFilePaths } from '../../../../../src/shared/native-chat/file-access/native-chat-file-link-tree'
import { parseGrowingMobileMarkdownTree } from './mobile-markdown-growing-tree'

/** Where each link in the tree goes when tapped. */
function linkTargets(node: Nodes): string[] {
  const own = node.type === 'link' ? [node.url] : []
  return 'children' in node ? [...own, ...node.children.flatMap(linkTargets)] : own
}

/** The phone chat's tree, linked as useMobileMarkdownTree links it, with every named file present. */
function phoneLinks(reply: string): string[] {
  const { root } = parseGrowingMobileMarkdownTree(null, reply, false, true, (tree) =>
    linkNativeChatFilePaths(tree, () => true)
  )
  return linkTargets(root)
}

// Desktop chat follows GFM autolinks: http(s)://, www. and emails link, a bare host does not.
describe('phone Markdown autolinks', () => {
  it('keeps bare file names as words', () => {
    // An agent's reply that names files without backticks, as replies often do.
    const reply = 'I updated README.md and setup.py, moved the parser into lib.rs and ran build.sh.'

    expect(phoneLinks(reply)).toEqual([])
  })

  it('links a host without a scheme only after www.', () => {
    const reply =
      'The docs live on example.com and github.com/stablyai/orca, mirrored at www.example.com.'

    expect(phoneLinks(reply)).toEqual(['http://www.example.com'])
  })

  it('still links web addresses and emails', () => {
    const web = 'Open https://example.com/docs or www.example.com, or write to someone@example.com.'
    expect(phoneLinks(web)).toEqual([
      'https://example.com/docs',
      'http://www.example.com',
      'mailto:someone@example.com'
    ])
  })

  it('leaves the punctuation and markup after a web address out of the link', () => {
    const reply = [
      '- https://github.com/acme/app/pull/1: login redirect',
      '- **https://github.com/acme/app/pull/2**: session restore',
      '- ~~https://github.com/acme/app/pull/3~~ closed',
      '- _https://github.com/acme/app/pull/4_',
      '- https://github.com/acme/app/tree/main/__tests__: new cases',
      '- ~~http://~~ http://localhost:3000/'
    ].join('\n')

    expect(phoneLinks(reply)).toEqual([
      'https://github.com/acme/app/pull/1',
      'https://github.com/acme/app/pull/2',
      'https://github.com/acme/app/pull/3',
      'https://github.com/acme/app/pull/4',
      'https://github.com/acme/app/tree/main/__tests__',
      'http://localhost:3000/'
    ])
  })
})
