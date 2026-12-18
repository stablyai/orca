// @vitest-environment happy-dom
import { fireEvent, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { renderTspFixture } from './tsp-static-document.test-fixture'
import { TSP_DATA_ELEMENTS } from './tsp-data-elements'
import { formatTspElapsed } from './tsp-status-elements'
import { tspKeyCaps, tspKeyLabel } from './tsp-key-labels'
import { tspLucideIcon, tspStripGlyphs } from './tsp-named-icon'
import { tspCompactJson } from './TspJsonElement'
import { tspWithContentKeys } from './tsp-content-keys'

describe('TSP data elements', () => {
  it('lays out kv pairs and table cells by column id', () => {
    const { container } = renderTspFixture(
      {
        id: 'root',
        k: 'kv',
        p: { items: [{ k: 'Model', v: [{ t: 'Opus', s: 'strong' }] }, 'junk'] }
      },
      TSP_DATA_ELEMENTS
    )
    expect(container.querySelector('dt')?.textContent).toBe('Model')
    expect(container.querySelector('dd')?.textContent).toBe('Opus')
    renderTspFixture(
      {
        id: 't',
        k: 'table',
        p: {
          cols: [
            { id: 'run', head: 'Run' },
            { id: 'score', head: 'Score', align: 'end' }
          ],
          rows: [{ id: 'r1', cells: { score: '0.87', run: 'tuned' } }]
        }
      },
      TSP_DATA_ELEMENTS
    )
    const cells = screen.getAllByRole('cell').map((cell) => cell.textContent)
    expect(cells).toEqual(['tuned', '0.87'])
  })

  it('sends tree toggles with the item and leaves json folding local', () => {
    const { events, container } = renderTspFixture(
      {
        id: 'root',
        k: 'tree',
        p: {
          nodes: [{ id: 'src', label: 'src', open: false, children: [{ id: 'a', label: 'a.ts' }] }]
        }
      },
      TSP_DATA_ELEMENTS
    )
    fireEvent.click(screen.getByRole('button', { name: 'src' }))
    expect(events).toEqual([{ ev: 'toggle', id: 'root', open: true, item: 'src' }])
    expect(container.textContent).not.toContain('a.ts')

    const json = renderTspFixture(
      {
        id: 'j',
        k: 'json',
        p: { value: { list: Array.from({ length: 30 }, (_, i) => i), ok: true } }
      },
      TSP_DATA_ELEMENTS
    )
    expect(json.container.textContent).toContain('30 items')
    fireEvent.click(screen.getByRole('button', { name: /list/ }))
    expect(json.container.textContent).toContain('29')
    expect(json.events).toEqual([])
  })

  it('draws empty JSON roots and folds values too deep to serialize', () => {
    const empty = renderTspFixture({ id: 'j', k: 'json', p: { value: [] } }, TSP_DATA_ELEMENTS)
    expect(empty.container.textContent).toBe('[]')
    let deep: unknown = 1
    for (let level = 0; level < 100_000; level++) {
      deep = [deep]
    }
    expect(tspCompactJson(deep, 60)).toBeUndefined()
    expect(tspCompactJson({ a: [1, 'x'], b: null }, 60)).toBe('{"a":[1,"x"],"b":null}')
  })

  it('gives repeated and delimiter-like entries distinct content keys', () => {
    const keys = tspWithContentKeys(['x', 'x', 'x\u00001', '0:x'], (item) => item).map(
      (entry) => entry.key
    )
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('formats elapsed time and freezes it at stopped', () => {
    expect(formatTspElapsed(8_400, 'short')).toBe('8s')
    expect(formatTspElapsed(65_000, 'short')).toBe('1m 05s')
    expect(formatTspElapsed(7_380_000, 'short')).toBe('2h 03m')
    expect(formatTspElapsed(3_723_000, 'clock')).toBe('1:02:03')
    const { container } = renderTspFixture(
      { id: 'e', k: 'elapsed', p: { age: 500_000, stopped: 58, format: 'short' } },
      TSP_DATA_ELEMENTS
    )
    expect(container.textContent).toBe('0s')
  })

  it('splits chords into platform key caps', () => {
    expect(tspKeyCaps(['ctrl+c'])).toEqual(['ctrl', 'c'])
    expect(tspKeyCaps(['ctrl++', 'up'])).toEqual(['ctrl', '+', 'up'])
    expect(tspKeyLabel('alt', true)).toBe('⌥')
    expect(tspKeyLabel('alt', false)).toBe('Alt')
    expect(tspKeyLabel('f5', false)).toBe('F5')
    expect(tspKeyLabel('__proto__', false)).toBe('__proto__')
    expect(tspLucideIcon('__proto__')).toBeUndefined()
    expect(tspLucideIcon('icon.constructor')).toBeUndefined()
  })

  it('draws meters from value and thresholds, and named or provider icons', () => {
    const { container } = renderTspFixture(
      {
        id: 'root',
        k: 'meter',
        p: {
          value: 0.95,
          label: '95%',
          thresholds: { warn: 0.6, bad: 0.9 },
          actions: { click: 'status.context' }
        }
      },
      TSP_DATA_ELEMENTS
    )
    const meter = screen.getByRole('meter')
    expect(meter.getAttribute('aria-valuenow')).toBe('95')
    expect(container.querySelector('.bg-destructive')).toBeTruthy()

    const icons = renderTspFixture(
      {
        id: 'i',
        k: 'icon',
        p: { name: 'provider:open-router', actions: { click: 'copy-answer' } }
      },
      TSP_DATA_ELEMENTS
    )
    expect(icons.container.textContent).toBe('OR')
    fireEvent.click(screen.getByText('OR'))
    expect(icons.events).toEqual([{ ev: 'action', id: 'i', act: 'copy-answer' }])
  })

  it('never draws Nerd Font glyphs: known ones become icons or omp plain text, others drop', () => {
    expect(tspStripGlyphs('\u{f067a} 0.22')).toBe('(sub) 0.22')
    expect(tspStripGlyphs('Press \u{f8ff}\u{e0b0} now')).toBe('Press ▕ now')
    const { container } = renderTspFixture(
      {
        id: 't',
        k: 'icon',
        p: { name: '\u{f00c}', title: 'ok \u{f8ff}' }
      },
      TSP_DATA_ELEMENTS
    )
    expect(container.querySelector('svg')).toBeTruthy()
    expect(container.querySelector('[data-tsp-id="t"]')?.getAttribute('title')).toBe('ok')
    expect(/[\u{E000}-\u{F8FF}\u{F0000}-\u{FFFFD}]/u.test(container.textContent ?? '')).toBe(false)
  })

  it('merges close meter marks into one tick', () => {
    const { container } = renderTspFixture(
      {
        id: 'm',
        k: 'meter',
        p: { value: 0.02, marks: [{ at: 0.66, title: 'a' }, { at: 0.69, title: 'b' }, { at: 0.9 }] }
      },
      TSP_DATA_ELEMENTS
    )
    const ticks = container.querySelectorAll('.w-px')
    expect(ticks).toHaveLength(2)
    expect(ticks[0].getAttribute('title')).toBe('a\nb')
  })

  it('draws the builtin omp mark and a placeholder until a blob arrives', () => {
    renderTspFixture(
      { id: 'img', k: 'image', p: { builtin: 'omp', alt: 'omp', w: 128 } },
      TSP_DATA_ELEMENTS
    )
    expect(screen.getByRole('img', { name: 'omp' })).toBeTruthy()
    renderTspFixture(
      { id: 'img2', k: 'image', p: { blob: 'abc', alt: 'chart', w: 200, h: 100 } },
      TSP_DATA_ELEMENTS
    )
    expect(screen.getByRole('img', { name: 'chart' }).tagName).toBe('SPAN')
  })
})
