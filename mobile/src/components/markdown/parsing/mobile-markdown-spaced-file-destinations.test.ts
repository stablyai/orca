import { describe, expect, it } from 'vitest'
import { parseMobileMarkdownTree } from './mobile-markdown-tree'
import { mobileNativeChatMarkdownImageSources } from '../../../session/native-chat/transcript/message-content/mobile-native-chat-markdown-image-sources'
import { routeNativeChatHref } from '../../../../../src/shared/native-chat/file-access/native-chat-href-routing'

describe('mobileMarkdownSpacedFileDestinations', () => {
  it('parses local file images and links with spaces and discovers them as rendered image sources', () => {
    const macShot =
      '/Users/alice/Library/Application Support/orca/agy-sessions/run/scratch/shot (1).png'
    const winShot = 'C:\\Users\\Alice Smith\\AppData\\Local\\orca\\shot.png'
    const tree = parseMobileMarkdownTree(
      [
        `![Preview](${macShot})`,
        `![Windows](${winShot})`,
        '![Title](/path/no-space.png "Keep title")',
        '`![Inline](/Users/alice/Application Support/shot.png)`',
        '[note](foo bar baz)'
      ].join('\n\n'),
      false,
      true
    )

    expect(tree.children[0]).toMatchObject({
      type: 'paragraph',
      children: [{ type: 'image', alt: 'Preview' }]
    })
    const firstImage =
      tree.children[0]?.type === 'paragraph' && tree.children[0].children[0]?.type === 'image'
        ? tree.children[0].children[0]
        : null
    expect(routeNativeChatHref(firstImage?.url)).toEqual({
      kind: 'file',
      pathText: macShot,
      line: null,
      column: null
    })

    const secondImage =
      tree.children[1]?.type === 'paragraph' && tree.children[1].children[0]?.type === 'image'
        ? tree.children[1].children[0]
        : null
    expect(routeNativeChatHref(secondImage?.url)).toEqual({
      kind: 'file',
      pathText: winShot,
      line: null,
      column: null
    })

    expect(tree.children[2]).toMatchObject({
      type: 'paragraph',
      children: [{ type: 'image', url: '/path/no-space.png', alt: 'Title' }]
    })
    expect(tree.children[3]).toMatchObject({
      type: 'paragraph',
      children: [
        { type: 'inlineCode', value: '![Inline](/Users/alice/Application Support/shot.png)' }
      ]
    })
    expect(tree.children[4]).toMatchObject({
      type: 'paragraph',
      children: [{ type: 'text', value: '[note](foo bar baz)' }]
    })

    const sources = mobileNativeChatMarkdownImageSources({
      id: 'msg-1',
      role: 'assistant',
      blocks: [{ type: 'text', text: `![Preview](${macShot})` }]
    })
    expect(sources.map((src) => routeNativeChatHref(src))).toEqual([
      { kind: 'file', pathText: macShot, line: null, column: null }
    ])
  })
})
