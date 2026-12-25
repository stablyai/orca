// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { i18n } from '@/i18n/i18n'
import zhCatalog from '@/i18n/locales/zh.json'
import {
  CollapseAllFoldersButton,
  ExpandAllFoldersButton,
  FolderFilterBar
} from './FolderFilterBar'

afterEach(cleanup)

function renderBar(props: Partial<React.ComponentProps<typeof FolderFilterBar>> = {}) {
  const onClearAll = vi.fn()
  render(<FolderFilterBar empty onClearAll={onClearAll} {...props} />)
  return { onClearAll }
}

const emptyNote = () => document.querySelector('[data-bot-filter-empty]')
const exitFilter = () => document.querySelector<HTMLButtonElement>('[data-bot-exit-filter]')

describe('FolderFilterBar (12-26 S-EXIT-5/6/7/8: empty-state row only, Exit filter link, no clear bar)', () => {
  it('shows the no-match note and the Exit filter link on one row; clicking it calls onClearAll once', () => {
    const { onClearAll } = renderBar({ empty: true })
    expect(emptyNote()?.textContent).toBe('No bots match these filters.')
    const button = exitFilter()!
    expect(button.textContent).toBe('Exit filter')
    expect(button.getAttribute('aria-label')).toBe('Exit filter')
    fireEvent.click(button)
    expect(onClearAll).toHaveBeenCalledTimes(1)
  })

  it('S-EXIT-8: Exit filter is a plain link button — no aria-pressed, not a toggle', () => {
    renderBar({ empty: true })
    const button = exitFilter()!
    expect(button.tagName).toBe('BUTTON')
    expect(button.getAttribute('type')).toBe('button')
    expect(button.hasAttribute('aria-pressed')).toBe(false)
  })

  it('S-EXIT-8: Exit filter is keyboard-focusable with the Button base focus-visible ring (3px ring/50)', () => {
    renderBar({ empty: true })
    const button = exitFilter()!
    expect(button.className).toContain('focus-visible:ring-[3px]')
    expect(button.className).toContain('focus-visible:ring-ring/50')
    expect(button.hasAttribute('disabled')).toBe(false)
  })

  it('S-EXIT-6: no 只看… line, no clear-global / clear-folder / Clear filters button ever renders', () => {
    renderBar({ empty: true })
    const text = document.body.textContent ?? ''
    expect(text).not.toContain('Only "Running"')
    expect(text).not.toContain('Clear filters')
    expect(document.querySelector('[data-bot-filter-scope]')).toBeNull()
    expect(document.querySelector('[data-bot-clear-filters]')).toBeNull()
    expect(screen.getAllByRole('button')).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Exit filter' })).toBe(exitFilter())
  })

  it('empty=false (loose rows visible, no pressed badge on screen): the Exit filter link renders without the note', () => {
    renderBar({ empty: false })
    expect(emptyNote()).toBeNull()
    expect(exitFilter()!.textContent).toBe('Exit filter')
  })
})

describe('S-EXIT-8: zh locale Exit filter label', () => {
  beforeAll(async () => {
    i18n.addResourceBundle('zh', 'translation', zhCatalog as never, true, true)
    await i18n.changeLanguage('zh')
  })
  afterAll(async () => {
    i18n.removeResourceBundle('zh', 'translation')
    await i18n.changeLanguage('en')
  })

  it('in zh the aria-label and visible text are 退出筛选 (from the app catalog)', () => {
    renderBar({ empty: true })
    const button = exitFilter()!
    expect(button.getAttribute('aria-label')).toBe('退出筛选')
    expect(button.textContent).toBe('退出筛选')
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
