// @vitest-environment happy-dom
import type { Element, Text } from 'hast'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { MarkdownPreviewTableFileScope, MarkdownPreviewTableView } from './MarkdownPreviewTable'
import { resetMarkdownPreviewTableWidths } from './markdown-preview-table-widths'

afterEach(() => {
  cleanup()
  resetMarkdownPreviewTableWidths()
  vi.restoreAllMocks()
})

function text(value: string): Text {
  return { type: 'text', value }
}

function cell(tagName: 'th' | 'td', value: string): Element {
  return { type: 'element', tagName, properties: {}, children: [text(value)] }
}

function tableNode(): Element {
  const title =
    'Subtracted Kramers-Kronig Dispersion Sum Rules for Rotating Kerr Black Holes: Spherical-Harmonic Riesz Projection and Model-Independent Criteria'
  return {
    type: 'element',
    tagName: 'table',
    properties: { dataPreviewTableKey: '12' },
    position: {
      start: { line: 12, column: 1, offset: 0 },
      end: { line: 14, column: 1, offset: 1 }
    },
    children: [
      {
        type: 'element',
        tagName: 'thead',
        properties: {},
        children: [
          {
            type: 'element',
            tagName: 'tr',
            properties: {},
            children: [cell('th', '评级'), cell('th', '标题')]
          }
        ]
      },
      {
        type: 'element',
        tagName: 'tbody',
        properties: {},
        children: [
          {
            type: 'element',
            tagName: 'tr',
            properties: {},
            children: [cell('td', 'S'), cell('td', title)]
          }
        ]
      }
    ]
  }
}

function mockColumnRects(): void {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function mockRect(
    this: HTMLElement
  ) {
    if (this.tagName === 'TABLE') {
      return new DOMRect(0, 0, 320, 48)
    }
    if (this.tagName === 'TH' || this.tagName === 'TD') {
      const index = [...(this.parentElement?.children ?? [])].indexOf(this)
      const width = index === 0 ? 80 : 240
      return new DOMRect(index === 0 ? 0 : 80, 0, width, 40)
    }
    return new DOMRect()
  })
}

it('gives the long column more than the short one and scrolls instead of squeezing', () => {
  const { container } = render(
    <MarkdownPreviewTableView node={tableNode()}>
      <thead>
        <tr>
          <th>评级</th>
          <th>标题</th>
        </tr>
      </thead>
    </MarkdownPreviewTableView>
  )
  const columns = [...container.querySelectorAll('col')]
  expect(columns).toHaveLength(2)
  expect(columns[1]?.getAttribute('style')).toContain('42ch')
  expect(columns[0]?.getAttribute('style')).toContain('6ch')
  const tableStyle = container.querySelector('table')?.getAttribute('style')
  expect(tableStyle).not.toContain('min-width: 100%')
  expect(tableStyle).toContain('calc(')
  expect(container.querySelector('.markdown-table-scroll')).not.toBeNull()
})

it('drags one column wider and keeps a later chunk of the same table aligned', () => {
  mockColumnRects()
  const node = tableNode()
  const { container } = render(
    <MarkdownPreviewTableFileScope filePath="/papers/timeline.md">
      <MarkdownPreviewTableView node={node}>
        <thead>
          <tr>
            <th>评级</th>
            <th>标题</th>
          </tr>
        </thead>
      </MarkdownPreviewTableView>
      <MarkdownPreviewTableView node={node}>
        <tbody>
          <tr>
            <td>A</td>
            <td>Later chunk</td>
          </tr>
        </tbody>
      </MarkdownPreviewTableView>
    </MarkdownPreviewTableFileScope>
  )
  const handle = container.querySelector<HTMLElement>('[role="separator"]')
  if (!handle) {
    throw new Error('missing resize handle')
  }
  fireEvent.pointerDown(handle, { button: 0, clientX: 80, pointerId: 1 })
  fireEvent.pointerMove(handle, { clientX: 160, pointerId: 1 })
  fireEvent.pointerUp(handle, { button: 0, clientX: 160, pointerId: 1 })

  const widths = [...container.querySelectorAll('col')].map((column) =>
    column.getAttribute('style')
  )
  expect(widths.every((style, index) => style?.includes(index % 2 === 0 ? '160px' : '240px'))).toBe(
    true
  )
})

it('leaves a spanning table on the automatic browser layout', () => {
  const node: Element = {
    type: 'element',
    tagName: 'table',
    properties: {},
    children: [
      {
        type: 'element',
        tagName: 'tbody',
        properties: {},
        children: [
          {
            type: 'element',
            tagName: 'tr',
            properties: {},
            children: [
              {
                type: 'element',
                tagName: 'td',
                properties: { colSpan: 2 },
                children: [text('wide')]
              }
            ]
          }
        ]
      }
    ]
  }
  const { container } = render(
    <MarkdownPreviewTableView node={node}>
      <tbody>
        <tr>
          <td colSpan={2}>wide</td>
        </tr>
      </tbody>
    </MarkdownPreviewTableView>
  )
  expect(container.querySelector('colgroup')).toBeNull()
  expect(container.querySelector('.markdown-table-scroll')).not.toBeNull()
})

it('synchronizes horizontal scroll across chunks of the same table including late-mounted chunks', () => {
  const node = tableNode()
  const { container, rerender } = render(
    <MarkdownPreviewTableFileScope filePath="local:/docs/report.md">
      <MarkdownPreviewTableView node={node}>
        <thead>
          <tr>
            <th>评级</th>
            <th>标题</th>
          </tr>
        </thead>
      </MarkdownPreviewTableView>
      <MarkdownPreviewTableView node={node}>
        <tbody>
          <tr>
            <td>A</td>
            <td>Chunk 1</td>
          </tr>
        </tbody>
      </MarkdownPreviewTableView>
    </MarkdownPreviewTableFileScope>
  )
  const scrollers = [...container.querySelectorAll<HTMLDivElement>('.markdown-table-scroll')]
  expect(scrollers).toHaveLength(2)
  scrollers[0].scrollLeft = 140
  fireEvent.scroll(scrollers[0])
  expect(scrollers[1].scrollLeft).toBe(140)

  // A third chunk mounted later must pick up the shared horizontal scroll position.
  rerender(
    <MarkdownPreviewTableFileScope filePath="local:/docs/report.md">
      <MarkdownPreviewTableView node={node}>
        <thead>
          <tr>
            <th>评级</th>
            <th>标题</th>
          </tr>
        </thead>
      </MarkdownPreviewTableView>
      <MarkdownPreviewTableView node={node}>
        <tbody>
          <tr>
            <td>A</td>
            <td>Chunk 1</td>
          </tr>
        </tbody>
      </MarkdownPreviewTableView>
      <MarkdownPreviewTableView node={node}>
        <tbody>
          <tr>
            <td>B</td>
            <td>Chunk 2</td>
          </tr>
        </tbody>
      </MarkdownPreviewTableView>
    </MarkdownPreviewTableFileScope>
  )
  const updated = [...container.querySelectorAll<HTMLDivElement>('.markdown-table-scroll')]
  expect(updated[2].scrollLeft).toBe(140)
})
