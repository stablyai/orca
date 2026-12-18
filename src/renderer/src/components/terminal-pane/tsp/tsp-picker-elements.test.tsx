// @vitest-environment happy-dom
import { cleanup, fireEvent } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TSP_PICKER_ELEMENTS } from './tsp-picker-elements'
import { renderTspFixture, type TspFixtureNode } from './tsp-static-document.test-fixture'

const ITEMS = [
  { id: 'anthropic/opus', label: 'Claude Opus', mono: true },
  { id: 'openai/gpt', label: 'GPT' },
  { id: 'off/locked', label: 'Locked', disabled: 'No key' }
]

function inLayer(picker: TspFixtureNode): TspFixtureNode {
  return { id: 's:1', k: 'col', c: [{ id: 'layer', k: 'col', c: [picker] }] }
}

function picker(props: Record<string, unknown>): TspFixtureNode {
  return { id: 'pk', k: 'picker', p: { title: 'Models', items: ITEMS, ...props } }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('picker', () => {
  it('selects on the first press and activates the selected or re-pressed row', () => {
    const view = renderTspFixture(picker({ selected: 'anthropic/opus' }), TSP_PICKER_ELEMENTS)
    fireEvent.click(view.getByText('GPT'))
    fireEvent.click(view.getByText('GPT'))
    fireEvent.click(view.getByText('Claude Opus'))
    fireEvent.click(view.getByText('Locked'))
    expect(view.events).toEqual([
      { ev: 'select', id: 'pk', item: 'openai/gpt' },
      { ev: 'activate', id: 'pk', item: 'openai/gpt' },
      { ev: 'activate', id: 'pk', item: 'anthropic/opus' }
    ])
  })

  it('treats a slow second press on an unselected row as a select, not a double click', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000)
    const view = renderTspFixture(picker({ selected: 'anthropic/opus' }), TSP_PICKER_ELEMENTS)
    fireEvent.click(view.getByText('GPT'))
    now.mockReturnValue(5_000)
    fireEvent.click(view.getByText('GPT'))
    expect(view.events).toEqual([
      { ev: 'select', id: 'pk', item: 'openai/gpt' },
      { ev: 'select', id: 'pk', item: 'openai/gpt' }
    ])
  })

  it('follows `order` with group heads', () => {
    const view = renderTspFixture(
      picker({ order: [{ group: 'recent', label: 'Recent', count: 1 }, 'openai/gpt'] }),
      TSP_PICKER_ELEMENTS
    )
    expect(view.getByText('Recent')).toBeTruthy()
    expect(view.queryByText('Claude Opus')).toBeNull()
    expect(view.getAllByRole('option')).toHaveLength(1)
  })

  it('sends scopes, tabs, head actions and close as actions', () => {
    const view = renderTspFixture(
      picker({
        scopes: [{ id: 'provider:anthropic', label: 'Anthropic' }],
        tabs: [{ id: 'all', label: 'All' }],
        actions: [
          { id: 'task', label: 'Task model', head: true },
          { id: 'pin', label: 'Pin' }
        ]
      }),
      TSP_PICKER_ELEMENTS
    )
    fireEvent.click(view.getByText('Anthropic'))
    fireEvent.click(view.getByRole('tab', { name: 'All' }))
    fireEvent.click(view.getByRole('button', { name: 'Task model' }))
    fireEvent.click(view.getByRole('button', { name: 'Pin' }))
    fireEvent.click(view.getByRole('button', { name: 'Close' }))
    expect(view.events).toEqual([
      { ev: 'action', id: 'pk', act: 'scope', value: 'provider:anthropic' },
      { ev: 'action', id: 'pk', act: 'tab', value: 'all' },
      { ev: 'action', id: 'pk', act: 'task' },
      { ev: 'action', id: 'pk', act: 'pin' },
      { ev: 'action', id: 'pk', act: 'close' }
    ])
  })

  it('closes from the backdrop when it is the layer sheet', () => {
    const view = renderTspFixture(inLayer(picker({})), TSP_PICKER_ELEMENTS)
    const backdrop = view.container.querySelector('[data-tsp-id="pk"]')
    expect(backdrop).not.toBeNull()
    fireEvent.click(backdrop!)
    fireEvent.click(view.getByText('GPT'))
    expect(view.events).toEqual([
      { ev: 'action', id: 'pk', act: 'close' },
      { ev: 'select', id: 'pk', item: 'openai/gpt' }
    ])
  })

  it('lets a press on text in a modal sheet start a selection', () => {
    const view = renderTspFixture(inLayer(picker({})), TSP_PICKER_ELEMENTS)
    expect(fireEvent.mouseDown(view.getByText('Models'))).toBe(true)
    expect(fireEvent.mouseDown(view.container.querySelector('[data-tsp-id="pk"]')!)).toBe(false)
  })

  it('asks for the rows a windowed list scrolls to', () => {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(36)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(360)
    const view = renderTspFixture(
      picker({ order: ['anthropic/opus', 'openai/gpt'], window: { at: 0, size: 500 } }),
      TSP_PICKER_ELEMENTS
    )
    const list = view.getByRole('listbox')
    list.scrollTop = 3600
    fireEvent.scroll(list)
    fireEvent.scroll(list)
    expect(view.events).toEqual([{ ev: 'range', id: 'pk', from: 100, to: 110 }])
  })

  it('keeps the label whole and folds extra role chips into a count', () => {
    const chips = ['default', 'smol', 'slow', 'tiny', 'memory', 'widget', 'judge'].map(
      (text, index) => ({ text, on: index === 0 })
    )
    const view = renderTspFixture(
      picker({ items: [{ id: 'm', label: 'Claude Opus 5.5', chips }] }),
      TSP_PICKER_ELEMENTS
    )
    expect(view.getByText('Claude Opus 5.5')).toBeTruthy()
    expect(view.queryByText('memory')).toBeNull()
    expect(view.getByText('+4').getAttribute('title')).toBe('tiny, memory, widget, judge')
  })

  it('shows loading and empty states', () => {
    const loading = renderTspFixture(
      picker({ state: 'loading', message: 'Fetching models' }),
      TSP_PICKER_ELEMENTS
    )
    expect(loading.getByText('Fetching models')).toBeTruthy()
    loading.unmount()
    const empty = renderTspFixture(
      picker({ items: [], empty: 'No models available' }),
      TSP_PICKER_ELEMENTS
    )
    expect(empty.getByText('No models available')).toBeTruthy()
  })
})

describe('prefs', () => {
  const prefs: TspFixtureNode = {
    id: 'pf',
    k: 'prefs',
    p: {
      title: 'omp settings',
      page: 'appearance',
      pages: [
        { id: 'appearance', label: 'Appearance' },
        { id: 'model', label: 'Model' }
      ],
      focus: 'ui.compact',
      sections: [
        {
          id: 'look',
          title: 'Look',
          rows: [
            {
              id: 'ui.compact',
              label: 'Compact',
              changed: true,
              control: { k: 'switch', on: true }
            },
            {
              id: 'ui.density',
              label: 'Density',
              control: {
                k: 'choice',
                value: 'cozy',
                options: [
                  { value: 'cozy', label: 'Cozy' },
                  { value: 'tight', label: 'Tight' }
                ]
              }
            },
            {
              id: 'theme.dark',
              label: 'Dark theme',
              control: {
                k: 'choice',
                style: 'menu',
                value: 'night',
                options: [{ value: 'night', label: 'Night' }]
              }
            },
            {
              id: 'ui.width',
              label: 'Width',
              control: { k: 'number', value: 80, min: 40, max: 120, step: 10 }
            }
          ]
        }
      ]
    }
  }

  it('sends control changes, resets, page switches and row picks', () => {
    const view = renderTspFixture(prefs, TSP_PICKER_ELEMENTS)
    fireEvent.click(view.getByRole('switch', { name: 'Compact' }))
    fireEvent.click(view.getByRole('radio', { name: 'Tight' }))
    fireEvent.click(view.getByRole('button', { name: 'Increase' }))
    fireEvent.click(view.getByRole('button', { name: 'Reset Compact' }))
    fireEvent.click(view.getByRole('button', { name: /Night/ }))
    fireEvent.click(view.getByRole('button', { name: 'Model' }))
    fireEvent.click(view.getByText('Density'))
    fireEvent.click(view.getByText('Compact'))
    expect(view.events).toEqual([
      { ev: 'change', id: 'pf', item: 'ui.compact', value: false },
      { ev: 'change', id: 'pf', item: 'ui.density', value: 'tight' },
      { ev: 'change', id: 'pf', item: 'ui.width', value: 90 },
      { ev: 'change', id: 'pf', item: 'ui.compact', value: null },
      { ev: 'action', id: 'pf', act: 'edit', value: 'theme.dark' },
      { ev: 'action', id: 'pf', act: 'page', value: 'model' },
      { ev: 'select', id: 'pf', item: 'ui.density' },
      { ev: 'activate', id: 'pf', item: 'ui.compact' }
    ])
  })

  it('masks a secret while editing and keeps reset off on a disabled row', () => {
    const row = {
      id: 'api.key',
      label: 'API key',
      changed: true,
      disabled: 'Managed by policy',
      control: { k: 'text', value: 'sk-123', secret: true }
    }
    const view = renderTspFixture(
      {
        id: 'pf',
        k: 'prefs',
        p: {
          sections: [{ id: 'keys', title: 'Keys', rows: [row] }],
          editing: { row: 'api.key', draft: 'sk-1234', cursor: 3 }
        }
      },
      TSP_PICKER_ELEMENTS
    )
    expect(view.container.textContent).not.toContain('sk-1')
    expect(view.container.textContent).toContain('•••••••')
    fireEvent.click(view.getByRole('button', { name: 'Reset API key' }))
    expect(view.events).toEqual([])
  })
})
