import type { Nodes } from 'mdast'
import { expect, it } from 'vitest'
import { parseMobileMarkdownTree } from './mobile-markdown-tree'

/** Where each link in the tree goes when tapped. */
function linkTargets(node: Nodes): string[] {
  const own = node.type === 'link' ? [node.url] : []
  return 'children' in node ? [...own, ...node.children.flatMap(linkTargets)] : own
}

it('leaves the punctuation and markup after a web address out of the link', () => {
  const reply = [
    '- https://github.com/acme/app/pull/1: login redirect',
    '- **https://github.com/acme/app/pull/2**: session restore',
    '- ~~https://github.com/acme/app/pull/3~~ closed',
    '- _https://github.com/acme/app/pull/4_',
    '- https://github.com/acme/app/tree/main/__tests__: new cases',
    '- ~~http://~~ http://localhost:3000/'
  ].join('\n')

  expect(linkTargets(parseMobileMarkdownTree(reply, false, true))).toEqual([
    'https://github.com/acme/app/pull/1',
    'https://github.com/acme/app/pull/2',
    'https://github.com/acme/app/pull/3',
    'https://github.com/acme/app/pull/4',
    'https://github.com/acme/app/tree/main/__tests__',
    'http://localhost:3000/'
  ])
})
