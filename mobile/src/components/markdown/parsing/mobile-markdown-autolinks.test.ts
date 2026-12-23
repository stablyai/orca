import type { Nodes, Root } from 'mdast'
import { describe, expect, it } from 'vitest'
import { linkNativeChatFilePaths } from '../../../../../src/shared/native-chat/file-access/native-chat-file-link-tree'
import { parseGrowingMobileMarkdownTree } from './mobile-markdown-growing-tree'

/** Where each link in the tree goes when tapped. */
function linkTargets(node: Nodes): string[] {
  const own = node.type === 'link' ? [node.url] : []
  return 'children' in node ? [...own, ...node.children.flatMap(linkTargets)] : own
}

/** The phone chat's tree, linked as useMobileMarkdownTree links it, with every named file present. */
function phoneTree(reply: string): Root {
  const { root } = parseGrowingMobileMarkdownTree(null, reply, false, true, (tree) =>
    linkNativeChatFilePaths(tree, () => true)
  )
  return root
}

function phoneLinks(reply: string): string[] {
  return linkTargets(phoneTree(reply))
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

  it('keeps double underscores in the destination inside nested emphasis', () => {
    const [block] = phoneTree('_~~**www.example.com/docs;v=1/__test-utils__**~~__').children
    const italic = block?.type === 'paragraph' && block.children[0]
    const strike = italic && italic.type === 'emphasis' && italic.children[0]
    const bold = strike && strike.type === 'delete' && strike.children[0]
    expect(bold && bold.type === 'strong' && linkTargets(bold)).toEqual([
      'http://www.example.com/docs;v=1/__test-utils__'
    ])
  })

  it('still links web addresses and emails', () => {
    const web = 'Open https://example.com/docs or www.example.com, or write to someone@example.com.'
    expect(phoneLinks(web)).toEqual([
      'https://example.com/docs',
      'http://www.example.com',
      'mailto:someone@example.com'
    ])
  })
})
