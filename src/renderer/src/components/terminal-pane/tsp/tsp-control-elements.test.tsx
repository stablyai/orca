// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import { renderTspFixture, type TspFixtureNode } from './tsp-static-document.test-fixture'
import { TSP_CONTROL_ELEMENTS } from './tsp-control-elements'

afterEach(cleanup)

describe('button', () => {
  it('sends its click action, splitting `a=b` into act and value', () => {
    const view = renderTspFixture(
      {
        id: 'row',
        k: 'buttons',
        c: [
          { id: 'plain', k: 'button', p: { text: 'Go' } },
          {
            id: 'custom',
            k: 'button',
            p: { text: 'Open', actions: { click: 'fleet.open=Audit' } }
          },
          { id: 'off', k: 'button', p: { text: 'Off', disabled: 'Not now' } }
        ]
      },
      TSP_CONTROL_ELEMENTS
    )
    fireEvent.click(screen.getByRole('button', { name: 'Go' }))
    fireEvent.click(screen.getByRole('button', { name: 'Open' }))
    fireEvent.click(screen.getByRole('button', { name: 'Off' }))
    expect(view.events).toEqual([
      { ev: 'action', id: 'plain', act: 'click' },
      { ev: 'action', id: 'custom', act: 'fleet.open', value: 'Audit' }
    ])
  })
})

describe('list', () => {
  const LIST: TspFixtureNode = {
    id: 'files',
    k: 'list',
    p: { selected: 'a' },
    c: [
      { id: 'a', k: 'item', p: { label: 'Alpha' } },
      { id: 'b', k: 'item', p: { label: 'Beta' } },
      { id: 'c', k: 'item', p: { label: 'Gamma', disabled: true } }
    ]
  }

  it('selects on a click and activates the selected or last-clicked row', () => {
    const view = renderTspFixture(LIST, TSP_CONTROL_ELEMENTS)
    fireEvent.click(screen.getByText('Beta'), { detail: 1 })
    fireEvent.click(screen.getByText('Beta'), { detail: 1 })
    fireEvent.click(screen.getByText('Alpha'), { detail: 1 })
    fireEvent.click(screen.getByText('Gamma'), { detail: 1 })
    expect(view.events).toEqual([
      { ev: 'select', id: 'files', item: 'b' },
      { ev: 'activate', id: 'files', item: 'b' },
      { ev: 'activate', id: 'files', item: 'a' }
    ])
  })

  it('activates once per double-click', () => {
    const view = renderTspFixture(LIST, TSP_CONTROL_ELEMENTS)
    const row = screen.getByText('Alpha')
    fireEvent.click(row, { detail: 1 })
    fireEvent.click(row, { detail: 2 })
    fireEvent.doubleClick(row)
    expect(view.events).toEqual([{ ev: 'activate', id: 'files', item: 'a' }])
  })

  it('still activates a double-clicked row right after another row activated', () => {
    const view = renderTspFixture(LIST, TSP_CONTROL_ELEMENTS)
    fireEvent.click(screen.getByText('Alpha'), { detail: 1 })
    const beta = screen.getByText('Beta')
    fireEvent.click(beta, { detail: 1 })
    fireEvent.click(beta, { detail: 2 })
    fireEvent.doubleClick(beta)
    expect(view.events).toEqual([
      { ev: 'activate', id: 'files', item: 'a' },
      { ev: 'select', id: 'files', item: 'b' },
      { ev: 'activate', id: 'files', item: 'b' }
    ])
  })
})

describe('tabs', () => {
  it('selects a tab and closes one through its ×', () => {
    const view = renderTspFixture(
      {
        id: 'tabs',
        k: 'tabs',
        p: {
          active: 'one',
          items: [
            { id: 'one', label: 'One' },
            { id: 'two', label: 'Two', close: 'Close Two' }
          ]
        }
      },
      TSP_CONTROL_ELEMENTS
    )
    fireEvent.click(screen.getByRole('tab', { name: 'Two' }))
    fireEvent.click(screen.getByRole('button', { name: 'Close Two' }))
    expect(view.events).toEqual([
      { ev: 'select', id: 'tabs', item: 'two' },
      { ev: 'action', id: 'tabs', act: 'close-tab', value: 'two' }
    ])
  })
})

describe('menu', () => {
  it('reports opening and sends the chosen row, with `checked` for check rows', async () => {
    const view = renderTspFixture(
      {
        id: 'more',
        k: 'menu',
        p: {
          text: 'More',
          items: [
            { header: 'Plan' },
            'approve',
            '-',
            { id: 'prewalk', label: 'Prewalk', checked: true }
          ]
        }
      },
      TSP_CONTROL_ELEMENTS
    )
    await act(async () => {
      fireEvent.pointerDown(screen.getByRole('button', { name: 'More' }), {
        button: 0,
        ctrlKey: false,
        pointerType: 'mouse'
      })
    })
    await act(async () =>
      fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Prewalk' }))
    )
    expect(view.events).toEqual([
      { ev: 'toggle', id: 'more', open: true },
      { ev: 'action', id: 'more', act: 'prewalk', checked: false },
      { ev: 'toggle', id: 'more', open: false }
    ])
  })
})
