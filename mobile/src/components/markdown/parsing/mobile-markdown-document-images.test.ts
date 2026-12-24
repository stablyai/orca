import type { RootContent } from 'mdast'
import { describe, expect, it } from 'vitest'
import { parseMobileMarkdownTree } from './mobile-markdown-tree'

const README_HEADER = `<h1 align="center">
  <a href="https://example.com"><img src="assets/logo.png" alt="Demo" width="64" /></a>
  Demo
</h1>

<p align="center">
  <a href="https://example.com/stars"><img src="https://img.shields.io/badge/stars-1k-08C" alt="Stars" /></a>
  <img src="docs/downloads.svg" alt="Downloads" />
</p>

Inline <a href="https://example.com/ci"><img src="https://img.shields.io/badge/ci-passing-green" alt="CI"></a> badge.

<p>Made with <img src="assets/heart.svg" alt="love" width="16"> by us</p>

<table><tr><td>Use \`<img src="docs/a.png" alt="shot">\` here</td></tr></table>

<div align="center">
    <h3>Sponsors</h3>
    <img src="assets/sponsor.png" alt="Sponsor" width="200">
</div>

<p><a href="https://example.com/ada"><img src="https://example.com/ada.png" alt="" /><br /><sub><b>Ada</b></sub></a></p>

<p><a href="https://example.com"><picture><source srcset="assets/dark.png"><img src="assets/logo.png" alt="Logo"></picture><br></a></p>

<h1 align="center"><img src="assets/logo.png" alt="Logo" width="80"><br>Demo</h1>
`

function kids(node: RootContent | undefined): RootContent[] {
  return node && 'children' in node ? [...node.children] : []
}

/** Each image as `url`, `link` when a link holds only it, `centered` from its HTML. */
function images(node: RootContent | undefined, link?: string): unknown[] {
  if (node?.type === 'image') {
    return [{ url: node.url, link, centered: node.data?.centered ?? false }]
  }
  const href = node?.type === 'link' ? node.url : link
  return kids(node).flatMap((child) => images(child, href))
}

describe('parseMobileMarkdownTree document images', () => {
  it('restores relative images in table cells but leaves image examples in code untouched', () => {
    const tag = '<img src="docs/shot.png" alt="Preview">'
    const source = `| Screenshot | Source |\n| --- | --- |\n| ${tag} | \`${tag}\` |`
    const [table] = parseMobileMarkdownTree(source, false, false, undefined, true).children
    const [preview, code] = kids(kids(table)[1])
    expect(images(preview)).toEqual([{ url: 'docs/shot.png', link: undefined, centered: false }])
    expect(kids(code)).toEqual([{ type: 'inlineCode', value: tag }])
  })

  it('keeps a document’s HTML images in their heading, link and paragraph', () => {
    const [heading, badges, inline, icon, code, , sponsor, contributor, picture, stacked] =
      parseMobileMarkdownTree(README_HEADER, false, false, undefined, true).children

    expect(heading?.type).toBe('heading')
    expect(images(heading)).toEqual([
      { url: 'assets/logo.png', link: 'https://example.com', centered: true }
    ])
    expect(kids(heading).at(-1)).toEqual({ type: 'text', value: ' Demo' })
    expect(images(badges)).toEqual([
      {
        url: 'https://img.shields.io/badge/stars-1k-08C',
        link: 'https://example.com/stars',
        centered: true
      },
      { url: 'docs/downloads.svg', link: undefined, centered: true }
    ])
    expect(images(inline)).toEqual([
      {
        url: 'https://img.shields.io/badge/ci-passing-green',
        link: 'https://example.com/ci',
        centered: false
      }
    ])
    // An icon stays its alt text and code its tag, as before.
    expect(kids(icon)).toEqual([{ type: 'text', value: 'Made with love by us' }])
    expect(kids(code)).toContainEqual({
      type: 'inlineCode',
      value: '<img src="docs/a.png" alt="shot">'
    })
    // An indented image is not code, and a link around an avatar and a name stays the name.
    expect(images(sponsor)).toEqual([
      { url: 'assets/sponsor.png', link: undefined, centered: true }
    ])
    expect(images(contributor)).toEqual([])
    // A logo over its title keeps the title in the heading, on the next line.
    expect(kids(stacked).map((node) => node.type)).toEqual(['image', 'break', 'text'])
    expect(images(picture)).toEqual([
      { url: 'assets/logo.png', link: 'https://example.com', centered: false }
    ])
  })

  it('leaves chat’s HTML images as before: only a lone https one is an image', () => {
    const tree = parseMobileMarkdownTree(README_HEADER, false)
    expect(tree.children.flatMap((node) => images(node))).toEqual([
      {
        url: 'https://img.shields.io/badge/ci-passing-green',
        link: 'https://example.com/ci',
        centered: false
      }
    ])
  })

  it('reads links in a header’s indented HTML as links, never as code', () => {
    const header = `<div align="center">
  <p>
    Fast terminal emulator.
    <br />
    <a href="https://example.com/docs">Docs</a>
    ·
    <a href="https://example.com/issues">
      Report<br />
      <br />
      a bug
    </a>
  </p>
</div>`
    expect(parseMobileMarkdownTree(header, false).children).toEqual([
      { type: 'paragraph', children: [{ type: 'text', value: 'Fast terminal emulator.' }] },
      {
        type: 'paragraph',
        children: [
          {
            type: 'link',
            url: 'https://example.com/docs',
            children: [{ type: 'text', value: 'Docs' }]
          },
          { type: 'text', value: '\n·\n' },
          {
            type: 'link',
            url: 'https://example.com/issues',
            children: [{ type: 'text', value: 'Report\na bug' }]
          }
        ]
      }
    ])
  })
})
