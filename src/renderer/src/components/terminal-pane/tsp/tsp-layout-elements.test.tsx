// @vitest-environment happy-dom
import { fireEvent, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { renderTspFixture } from './tsp-static-document.test-fixture'
import { TSP_LAYOUT_ELEMENTS } from './tsp-layout-elements'
import { TSP_TEXT_ELEMENTS } from './tsp-text-elements'
import { TSP_DATA_ELEMENTS } from './tsp-data-elements'
import { tspExtentCss } from './tsp-layout-styles'

const ELEMENTS = { ...TSP_LAYOUT_ELEMENTS, ...TSP_TEXT_ELEMENTS, ...TSP_DATA_ELEMENTS }

describe('TSP layout elements', () => {
  it('maps row layout props and sizes, and tags every node with its id', () => {
    const { container } = renderTspFixture(
      {
        id: 'r',
        k: 'row',
        p: { gap: 'md', align: 'start', justify: 'between', wrap: true },
        c: [{ id: 'r.t', k: 'text', p: { text: 'hi', grow: 1, max: { w: '40ch', h: '3lines' } } }]
      },
      ELEMENTS
    )
    const row = container.querySelector('[data-tsp-id="r"]')
    expect(row?.className).toContain('gap-3')
    expect(row?.className).toContain('items-start')
    expect(row?.className).toContain('justify-between')
    expect(row?.className).toContain('flex-wrap')
    const text = container.querySelector<HTMLElement>('[data-tsp-id="r.t"]')
    expect(text?.style.flexGrow).toBe('1')
    expect(text?.style.maxWidth).toBe('40ch')
    expect(text?.style.maxHeight).toBe('3lh')
  })

  it('reads extents as ch, lines or fractions and rejects anything else', () => {
    expect(tspExtentCss('12ch')).toBe('12ch')
    expect(tspExtentCss('4lines')).toBe('4lh')
    expect(tspExtentCss(0.4)).toBe('40%')
    expect(tspExtentCss('20px')).toBeUndefined()
    expect(tspExtentCss(0)).toBe('0%')
    expect(tspExtentCss(-1)).toBeUndefined()
  })

  it('sends a custom click action and keeps built-in toggles for collapsible cards', () => {
    const { events } = renderTspFixture(
      {
        id: 'root',
        k: 'col',
        c: [
          {
            id: 'go',
            k: 'row',
            p: { actions: { click: 'status.model' } },
            c: [{ id: 'go.t', k: 'text', p: { text: 'Model' } }]
          },
          {
            id: 'card',
            k: 'card',
            p: { head: 'Read 3 files', collapsible: true, collapsed: true, preview: { lines: 2 } },
            c: [{ id: 'card.t', k: 'text', p: { text: 'body' } }]
          }
        ]
      },
      ELEMENTS
    )
    fireEvent.click(screen.getByText('Model'))
    fireEvent.click(screen.getByRole('button', { name: 'Read 3 files' }))
    expect(events).toEqual([
      { ev: 'action', id: 'go', act: 'status.model' },
      { ev: 'toggle', id: 'card', collapsed: false }
    ])
    // A folded card with a preview still shows its first lines.
    expect(screen.getByText('body')).toBeTruthy()
  })

  it('hides a folded card body without a preview and folds an open section', () => {
    const { container, events } = renderTspFixture(
      {
        id: 'root',
        k: 'col',
        c: [
          {
            id: 'card',
            k: 'card',
            p: { head: 'Checks', collapsible: true, collapsed: true },
            c: [{ id: 'c.t', k: 'text', p: { text: 'hidden body' } }]
          },
          {
            id: 'bare',
            k: 'card',
            p: { collapsible: true, collapsed: true },
            c: [{ id: 'b.t', k: 'text', p: { text: 'headless body' } }]
          },
          {
            id: 'sec',
            k: 'section',
            p: { head: 'Thought', collapsible: true, collapsed: false, role: 'omp.thinking' },
            c: [{ id: 's.t', k: 'text', p: { text: 'reasoning' } }]
          }
        ]
      },
      ELEMENTS
    )
    expect(screen.queryByText('hidden body')).toBeNull()
    expect(screen.getByText('reasoning')).toBeTruthy()
    expect(container.querySelector('[data-tsp-id="bare"] button')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Thought' }))
    expect(events).toEqual([{ ev: 'toggle', id: 'sec', collapsed: true }])
  })

  it('draws omp user cards as a prompt bubble with its tools outside', () => {
    const { container } = renderTspFixture(
      {
        id: 'u',
        k: 'card',
        p: { role: 'omp.user', tone: 'user' },
        c: [
          {
            id: 'u.tools',
            k: 'row',
            p: { role: 'omp.user.tools' },
            c: [{ id: 'u.time', k: 'text', p: { text: '08:51' } }]
          },
          { id: 'u.body', k: 'text', p: { text: 'Run ls' } }
        ]
      },
      ELEMENTS
    )
    const prompt = container.querySelector('[data-tsp-chat-part="prompt"]')
    const bubble = prompt?.firstElementChild
    expect(bubble?.textContent).toBe('Run ls')
    expect(prompt?.textContent).toContain('08:51')
  })

  it('gives empty containers no box, so they take no slot in a gap', () => {
    const { container } = renderTspFixture(
      {
        id: 'root',
        k: 'col',
        p: { gap: 'lg' },
        c: [
          { id: 'reply', k: 'col', p: { role: 'omp.assistant' } },
          { id: 'feet', k: 'row', p: {} },
          { id: 't', k: 'text', p: { text: 'kept' } }
        ]
      },
      ELEMENTS
    )
    expect(container.querySelector('[data-tsp-id="reply"]')).toBeNull()
    expect(container.querySelector('[data-tsp-id="feet"]')).toBeNull()
    expect(container.querySelector('[data-tsp-id="root"]')?.children).toHaveLength(1)
  })

  it('draws rule labels, spacers and pre-rendered ANSI rows', () => {
    const { container } = renderTspFixture(
      {
        id: 'root',
        k: 'col',
        c: [
          { id: 'rule', k: 'rule', p: { label: 'Earlier' } },
          { id: 'sp', k: 'spacer', p: { size: 'lg' } },
          { id: 'rows', k: 'rows', p: { cols: 40, lines: ['\u001b[31mred\u001b[0m plain'] } }
        ]
      },
      ELEMENTS
    )
    expect(screen.getByRole('separator').textContent).toBe('Earlier')
    expect(container.querySelector('[data-tsp-id="sp"]')?.className).toContain('h-5')
    const rows = container.querySelector<HTMLElement>('[data-tsp-id="rows"]')
    expect(rows?.textContent).toBe('red plain')
    expect(rows?.style.width).toBe('40ch')
  })
})
