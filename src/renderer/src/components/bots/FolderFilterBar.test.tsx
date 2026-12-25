// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CollapseAllFoldersButton,
  ExpandAllFoldersButton,
  FolderFilterBar
} from './FolderFilterBar'

afterEach(cleanup)

function renderBar(props: Partial<React.ComponentProps<typeof FolderFilterBar>> = {}) {
  const onClearGlobal = vi.fn()
  const onClearFolder = vi.fn()
  const onClearAll = vi.fn()
  render(
    <FolderFilterBar
      global={false}
      folders={[]}
      empty={false}
      onClearGlobal={onClearGlobal}
      onClearFolder={onClearFolder}
      onClearAll={onClearAll}
      {...props}
    />
  )
  return { onClearGlobal, onClearFolder, onClearAll }
}

const scope = (id: string) => document.querySelector<HTMLElement>(`[data-bot-filter-scope="${id}"]`)
const emptyNote = () => document.querySelector('[data-bot-filter-empty]')
const clearAll = () => document.querySelector<HTMLButtonElement>('[data-bot-clear-filters]')!

describe('FolderFilterBar', () => {
  it('shows a global line with its own clear button only when global is on', () => {
    const { onClearGlobal, onClearAll } = renderBar({ global: true })
    expect(scope('global')?.textContent).toBe('Only "Running" (all folders)')
    const rowButton = screen.getByRole('button', { name: 'Clear filters · global filter' })
    fireEvent.click(rowButton)
    expect(onClearGlobal).toHaveBeenCalledTimes(1)
    fireEvent.click(clearAll())
    expect(onClearAll).toHaveBeenCalledTimes(1)
  })

  it('shows one line per folder with its name and a scoped clear button', () => {
    const { onClearFolder, onClearAll } = renderBar({
      folders: [
        { id: 'f-a', name: 'Ops' },
        { id: 'f-b', name: 'Design' }
      ]
    })
    expect(scope('f-a')?.textContent).toBe('Only "Running" · Ops')
    expect(scope('f-b')?.textContent).toBe('Only "Running" · Design')
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters · folder filter: Ops' }))
    expect(onClearFolder).toHaveBeenCalledTimes(1)
    expect(onClearFolder).toHaveBeenCalledWith('f-a')
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters · folder filter: Design' }))
    expect(onClearFolder).toHaveBeenLastCalledWith('f-b')
    fireEvent.click(clearAll())
    expect(onClearAll).toHaveBeenCalledTimes(1)
  })

  it('WCAG 2.5.3 Label in Name: each clear button aria-label contains its visible text', () => {
    renderBar({ global: true, folders: [{ id: 'f-a', name: 'Ops' }] })
    const buttons = screen.getAllByRole('button', { name: /Clear filters/ })
    const visible = 'Clear filters'
    const rowButtons = buttons.filter((b) => b.getAttribute('aria-label') !== null)
    expect(rowButtons.length, 'global + folder buttons carry aria-label').toBe(2)
    for (const button of rowButtons) {
      const label = button.getAttribute('aria-label')!
      expect(button.textContent, 'visible text').toBe(visible)
      expect(label.startsWith(visible), `${label} starts with ${visible}`).toBe(true)
    }
    expect(screen.getByRole('button', { name: 'Clear filters · global filter' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Clear filters · folder filter: Ops' })).toBeTruthy()
  })

  it('always has the total Clear filters button, even with no source listed', () => {
    // empty with a filter on and nothing matched: the bar is reachable (never global:false, folders:[]).
    const { onClearAll } = renderBar({
      global: false,
      folders: [{ id: 'f-a', name: 'Ops' }],
      empty: true
    })
    expect(clearAll().textContent).toBe('Clear filters')
    fireEvent.click(clearAll())
    expect(onClearAll).toHaveBeenCalledTimes(1)
    // empty: the no-match note is on the bar together with the clear button.
    expect(emptyNote()?.textContent).toBe('No bots match these filters.')
    cleanup()
    renderBar({ empty: false })
    expect(emptyNote()).toBeNull()
  })

  it('when empty with filters on, the note and the filter lines and total button are all present', () => {
    renderBar({ global: true, folders: [{ id: 'f-a', name: 'Ops' }], empty: true })
    expect(emptyNote()?.textContent).toBe('No bots match these filters.')
    expect(scope('global')).toBeTruthy()
    expect(scope('f-a')).toBeTruthy()
    expect(clearAll()).toBeTruthy()
  })
})

describe('CollapseAllFoldersButton', () => {
  it('is an icon button named by label/title, calls onCollapse, and is not a toggle', () => {
    const onCollapse = vi.fn()
    render(<CollapseAllFoldersButton onCollapse={onCollapse} label="Collapse all folders" />)
    const button = screen.getByRole('button', { name: 'Collapse all folders' })
    expect(button.getAttribute('title')).toBe('Collapse all folders')
    expect(button.getAttribute('aria-pressed')).toBeNull()
    expect(button.getAttribute('aria-expanded')).toBeNull()
    fireEvent.click(button)
    expect(onCollapse).toHaveBeenCalledTimes(1)
  })
})

describe('ExpandAllFoldersButton (S-COL-1 / S-COL-4 / S-COL-15 / S-COL-20 / S-COL-30)', () => {
  it('is an always-enabled icon button named by aria-label and title, never a toggle, and calls onExpand once', () => {
    const onExpand = vi.fn()
    render(<ExpandAllFoldersButton onExpand={onExpand} label="Expand all folders" />)
    const button = screen.getByRole('button', { name: 'Expand all folders' })
    expect(button.getAttribute('title')).toBe('Expand all folders')
    expect(button.getAttribute('aria-pressed')).toBeNull()
    expect(button.getAttribute('aria-expanded')).toBeNull()
    expect(button.hasAttribute('disabled')).toBe(false)
    // Icon-only: no visible text other than the svg glyph.
    expect(button.textContent ?? '').toBe('')
    // ChevronsDown paths (lucide), not ChevronsUp.
    expect(Array.from(button.querySelectorAll('path')).map((p) => p.getAttribute('d'))).toEqual([
      'm7 6 5 5 5-5',
      'm7 13 5 5 5-5'
    ])
    fireEvent.click(button)
    expect(onExpand).toHaveBeenCalledTimes(1)
    // Clicking a second time is still the same action (idempotent, not a swap to collapse).
    fireEvent.click(button)
    expect(onExpand).toHaveBeenCalledTimes(2)
  })

  it('counter-case: 全部收起 is the mirror icon (ChevronsUp) and shares no aria state with 全部展开', () => {
    render(<CollapseAllFoldersButton onCollapse={vi.fn()} label="Collapse all folders" />)
    const button = screen.getByRole('button', { name: 'Collapse all folders' })
    expect(Array.from(button.querySelectorAll('path')).map((p) => p.getAttribute('d'))).toEqual([
      'm17 11-5-5-5 5',
      'm17 18-5-5-5 5'
    ])
    expect(button.hasAttribute('disabled')).toBe(false)
  })
})
