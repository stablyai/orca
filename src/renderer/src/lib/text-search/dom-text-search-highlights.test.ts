// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { findDomTextSearchRanges } from './dom-text-search-highlights'

const BLOCK_SELECTOR =
  'p, li, h1, h2, h3, h4, h5, h6, pre, blockquote, td, th, dd, dt, figcaption, summary, div'

function mount(html: string): HTMLElement {
  const root = document.createElement('div')
  root.innerHTML = html
  document.body.append(root)
  return root
}

function textNodes(root: HTMLElement): Text[] {
  const nodes: Text[] = []
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node instanceof Text) {
      nodes.push(node)
    }
  }
  return nodes
}

describe('findDomTextSearchRanges block grouping', () => {
  it('keeps matching per text node without a block group', () => {
    const root = mount('<p>Run the <strong>setup</strong> command now.</p>')
    expect(findDomTextSearchRanges(root, 'setup command')).toHaveLength(0)
    expect(findDomTextSearchRanges(root, 'setup')).toHaveLength(1)
  })

  it('matches a phrase split by bold inside one block', () => {
    const root = mount('<p>Run the <strong>setup</strong> command now.</p>')
    const ranges = findDomTextSearchRanges(root, 'setup command', {
      blockGroupSelector: BLOCK_SELECTOR
    })
    expect(ranges).toHaveLength(1)
    const [range] = ranges
    // The range maps the joined-text offsets back onto the surrounding nodes.
    expect(range.startContainer.textContent).toBe('setup')
    expect(range.startOffset).toBe(0)
    expect(range.endContainer.textContent).toBe(' command now.')
    expect(range.endOffset).toBe(8) // " command" is 8 chars incl. the leading space
  })

  it('matches a phrase split by a link inside one block', () => {
    const root = mount('<p>Run the <a href="./setup.md">setup</a> command now.</p>')
    const ranges = findDomTextSearchRanges(root, 'the setup command', {
      blockGroupSelector: BLOCK_SELECTOR
    })
    expect(ranges).toHaveLength(1)
    expect(ranges[0].startContainer.textContent).toBe('Run the ')
  })

  it('does not match across separate blocks', () => {
    const root = mount('<p>read the setup</p><p>command now</p>')
    expect(
      findDomTextSearchRanges(root, 'setup command', { blockGroupSelector: BLOCK_SELECTOR })
    ).toHaveLength(0)
  })

  it('still joins split spans inside code blocks', () => {
    const root = mount('<p>run <code><span>set</span><span>up</span></code> twice</p>')
    const ranges = findDomTextSearchRanges(root, 'setup', {
      joinedTextSelector: 'code',
      blockGroupSelector: BLOCK_SELECTOR
    })
    expect(ranges).toHaveLength(1)
    expect(ranges[0].startContainer.textContent).toBe('set')
  })

  it('counts one multi-node match, not one per node', () => {
    const root = mount('<p>Run the <strong>setup</strong> command now.</p>')
    const ranges = findDomTextSearchRanges(root, 'the setup command', {
      blockGroupSelector: BLOCK_SELECTOR
    })
    expect(ranges).toHaveLength(1)
    expect(textNodes(root)).toHaveLength(3)
  })

  it('keeps sibling raw HTML blocks in separate search groups', () => {
    const root = mount('<ul><li><div>a</div><div>b</div></li></ul>')
    expect(
      findDomTextSearchRanges(root, 'ab', { blockGroupSelector: BLOCK_SELECTOR })
    ).toHaveLength(0)
    expect(findDomTextSearchRanges(root, 'a', { blockGroupSelector: BLOCK_SELECTOR })).toHaveLength(
      1
    )
    expect(findDomTextSearchRanges(root, 'b', { blockGroupSelector: BLOCK_SELECTOR })).toHaveLength(
      1
    )
  })

  it('stops a block group at an empty nested block element', () => {
    const root = mount('<div>set<div></div>up setup</div>')
    const ranges = findDomTextSearchRanges(root, 'setup', { blockGroupSelector: BLOCK_SELECTOR })
    expect(ranges).toHaveLength(1)
    expect(ranges[0].startContainer.textContent).toBe('up setup')
    expect(ranges[0].startOffset).toBe(3)
    expect(
      findDomTextSearchRanges(root, 'up setup', { blockGroupSelector: BLOCK_SELECTOR })
    ).toHaveLength(1)
  })
})
