import { describe, expect, it } from 'vitest'
import { modPaneMarkdownUrlTransform } from './mod-pane-tree-inlines'
import { modPaneSvgDataUrl } from './mod-pane-picture'
import { readModPaneTree } from './mod-pane-tree'

describe('readModPaneTree', () => {
  it('keeps only what the panel can draw safely from a plugin-authored tree', () => {
    const tree = readModPaneTree({
      type: 'Box',
      props: { flexDirection: 'column', style: { position: 'fixed' }, backgroundColor: '#ff0000' },
      children: [
        { type: 'Svg', props: { source: '<svg><script>alert(1)</script></svg>', alt: 'pill' } },
        { type: 'Svg', props: { source: '<img src=x onerror=alert(1)>', alt: 'not svg' } },
        { type: 'Link', props: { href: 'javascript:alert(1)', label: 'bad' } },
        { type: 'Link', props: { href: 'https://example.com/a', label: 'good' } },
        { type: 'Client', props: { module: './x.tsx' } },
        { type: 'engine', ref: 1 },
        { type: 'Markdown', props: { text: '<b>hi</b>', dangerouslySetInnerHTML: { __html: 'x' } } }
      ]
    })
    expect(tree).toEqual({
      id: '0',
      kind: 'box',
      key: null,
      layout: expect.objectContaining({
        direction: 'column',
        surface: { css: '#ff0000' },
        place: null
      }),
      onHover: false,
      children: [
        {
          id: '0.0',
          kind: 'svg',
          key: null,
          src: `data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')}`,
          interactive: null,
          alt: 'pill',
          width: null,
          height: null
        },
        {
          id: '0.2',
          kind: 'text',
          key: null,
          style: expect.anything(),
          children: [
            {
              id: '0.2.0',
              kind: 'link',
              href: null,
              children: [{ id: '0.2.0.0', kind: 'string', text: 'bad' }]
            }
          ]
        },
        {
          id: '0.3',
          kind: 'text',
          key: null,
          style: expect.anything(),
          children: [
            {
              id: '0.3.0',
              kind: 'link',
              href: 'https://example.com/a',
              children: [{ id: '0.3.0.0', kind: 'string', text: 'good' }]
            }
          ]
        },
        { id: '0.4', kind: 'unsupported', element: 'Client' },
        { id: '0.6', kind: 'markdown', key: null, text: '<b>hi</b>', dim: false }
      ]
    })
    // A pane's Markdown keeps only http(s) links: no file, relative, script or image address.
    expect(modPaneMarkdownUrlTransform('https://example.com/a', 'href')).toBe(
      'https://example.com/a'
    )
    expect(modPaneMarkdownUrlTransform('file:///tmp/pane-note.txt', 'href')).toBe('')
    expect(modPaneMarkdownUrlTransform('notes/pane-note.md', 'href')).toBe('')
    expect(modPaneMarkdownUrlTransform('javascript:alert(1)', 'href')).toBe('')
    expect(modPaneMarkdownUrlTransform('https://example.com/pixel.png', 'src')).toBe('')
  })

  it('passes a plain CSS color and nothing that could load or add a declaration', () => {
    const colorOf = (value: string): unknown => {
      const node = readModPaneTree({ type: 'Box', props: { backgroundColor: value }, children: [] })
      return node?.kind === 'box' ? node.layout.surface : undefined
    }
    expect(colorOf('rgb(10, 20, 30)')).toEqual({ css: 'rgb(10, 20, 30)' })
    expect(colorOf('tomato')).toEqual({ css: 'tomato' })
    for (const bad of ['url(https://x.test/a)', 'var(--background)', 'red;position:fixed', '#12']) {
      expect(colorOf(bad)).toBeNull()
    }
  })
})

describe('modPaneSvgDataUrl', () => {
  it('reads an SVG past its comments without backtracking over them', () => {
    const comments = '<!---->'.repeat(5_000)
    expect(modPaneSvgDataUrl(`${comments}x`)).toBeNull()
    expect(modPaneSvgDataUrl('<!-- <svg>')).toBeNull()
    const url = modPaneSvgDataUrl(
      `<?xml version="1.0"?>\n<!-- <svg> --> ${comments}<svg><g/></svg>`
    )
    expect(atob(url?.split(',')[1] ?? '')).toBe(
      `<?xml version="1.0"?>\n<!-- <svg> --> ${comments}<svg xmlns="http://www.w3.org/2000/svg"><g/></svg>`
    )
  })
})
