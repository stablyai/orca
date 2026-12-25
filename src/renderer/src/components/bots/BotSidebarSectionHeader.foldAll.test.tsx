// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { DndContext } from '@dnd-kit/core'
import { i18n } from '@/i18n/i18n'
import zhCatalog from '@/i18n/locales/zh.json'
import { TooltipProvider } from '@/components/ui/tooltip'
import { BotSidebarSectionHeader } from './sidebar/BotSidebarSectionHeader'

// The Bots title row: 搜索 → 加号 → 全部展开 → 全部收起 (S-COL-1 / S-COL-15 / S-COL-20 / S-COL-21).
// Both fold-all buttons are always shown (S-COL-12/14/17/24/25/26/27) and never toggles (S-COL-4/5).
// The zh catalog is the app's own file: the names 全部展开 / 全部收起 must come from it (S-COL-19).

const zh = zhCatalog as unknown as { bots: { folders: { expandAll?: string; collapseAll?: string } } }
beforeAll(async () => {
  i18n.addResourceBundle('zh', 'translation', zh, true, true)
  await i18n.changeLanguage('zh')
})
afterAll(async () => {
  i18n.removeResourceBundle('zh', 'translation')
  await i18n.changeLanguage('en')
})

const baseProps = (): React.ComponentProps<typeof BotSidebarSectionHeader> => ({
  windowScoped: false,
  reorderable: false,
  collapsed: false,
  preview: { total: 4, attention: 0, unread: 0, working: 0 },
  toggleBots: () => {},
  collapseAll: { allCollapsed: false, toggle: () => {} } as never,
  searchOpen: false,
  facts: [],
  onOpenBot: () => {},
  onRenameBot: () => {},
  hasEntries: true,
  savedEntries: [] as never,
  searchButtonRef: { current: null },
  onToggleSearch: () => {},
  showSearch: true,
  newMenuOpen: false,
  onNewMenuOpenChange: () => {},
  canCreateGroup: false,
  onNewBot: () => {},
  onImport: () => {},
  onNewGroup: () => {},
  foldAllFolders: { expand: () => {}, collapse: () => {} }
})

function renderHeader(props: Partial<React.ComponentProps<typeof BotSidebarSectionHeader>> = {}) {
  return render(
    <DndContext>
      <TooltipProvider>
        <BotSidebarSectionHeader {...baseProps()} {...props} />
      </TooltipProvider>
    </DndContext>
  )
}

afterEach(cleanup)

const byName = (name: string): HTMLButtonElement => screen.getByRole('button', { name }) as HTMLButtonElement

describe('zh catalog names (S-COL-19 / S-COL-20 / S-COL-24)', () => {
  it('bots.folders.expandAll is 全部展开 and bots.folders.collapseAll is 全部收起', () => {
    expect(zh.bots.folders.expandAll).toBe('全部展开')
    expect(zh.bots.folders.collapseAll).toBe('全部收起')
  })
})

describe('BotSidebarSectionHeader fold-all buttons (S-COL-20/21/24/25)', () => {
  it('renders 全部展开 then 全部收起 with aria-label and title exactly their names, after search and plus', () => {
    renderHeader()
    const expand = byName('全部展开')
    const collapse = byName('全部收起')
    expect(expand.getAttribute('title')).toBe('全部展开')
    expect(collapse.getAttribute('title')).toBe('全部收起')
    // Not toggles: no aria-pressed / aria-expanded on either; never disabled (S-COL-4 / S-COL-26).
    for (const button of [expand, collapse]) {
      expect(button.getAttribute('aria-pressed')).toBeNull()
      expect(button.getAttribute('aria-expanded')).toBeNull()
      expect(button.hasAttribute('disabled')).toBe(false)
      expect(button.querySelector('svg')).not.toBeNull()
    }
    // S-COL-21: the actionable order is Search bots → new menu → 全部展开 → 全部收起 (collapse rightmost).
    const all = Array.from(document.querySelectorAll<HTMLButtonElement>('button'))
    const searchIdx = all.findIndex((b) => /搜索|Search/i.test(b.getAttribute('aria-label') ?? ''))
    const plusIdx = all.findIndex((b) => b.hasAttribute('data-bot-new-menu'))
    const expandIdx = all.indexOf(expand)
    const collapseIdx = all.indexOf(collapse)
    expect(searchIdx, 'search present').toBeGreaterThanOrEqual(0)
    expect(plusIdx, 'plus menu present').toBeGreaterThan(searchIdx)
    expect(expandIdx, 'expand after plus').toBeGreaterThan(plusIdx)
    expect(collapseIdx, 'collapse after expand').toBeGreaterThan(expandIdx)
    expect(collapseIdx, 'collapse is the last button in the row').toBe(all.length - 1)
    // S-COL-19: neither reuses the Bots section fold's own label.
    expect(expand.getAttribute('aria-label')).not.toBe('折叠所有 bots')
  })

  it('S-COL-4: each button keeps its own name after clicking; clicking calls its own handler once (no toggle swap)', () => {
    const expand = vi.fn()
    const collapse = vi.fn()
    renderHeader({ foldAllFolders: { expand, collapse } })
    fireEvent.click(byName('全部展开'))
    expect(expand).toHaveBeenCalledTimes(1)
    expect(collapse).toHaveBeenCalledTimes(0)
    expect(byName('全部展开')).toBeTruthy()
    expect(byName('全部收起')).toBeTruthy()
    fireEvent.click(byName('全部收起'))
    expect(collapse).toHaveBeenCalledTimes(1)
    expect(byName('全部展开').getAttribute('title')).toBe('全部展开')
    expect(byName('全部收起').getAttribute('title')).toBe('全部收起')
  })

  it('S-COL-30: 全部展开 uses ChevronsDown paths, 全部收起 uses ChevronsUp paths', () => {
    renderHeader()
    const paths = (name: string) => Array.from(byName(name).querySelectorAll('path')).map((p) => p.getAttribute('d'))
    expect(paths('全部展开')).toEqual(['m7 6 5 5 5-5', 'm7 13 5 5 5-5'])
    expect(paths('全部收起')).toEqual(['m17 11-5-5-5 5', 'm17 18-5-5-5 5'])
  })

  it('S-COL-12/14/17/24/25: both stay rendered whatever the list state (no entries, folded-all, no handler)', () => {
    // No entries at all: still present (previously the gate hid 全部收起).
    renderHeader({ hasEntries: false, savedEntries: [] as never })
    expect(byName('全部展开')).toBeTruthy()
    expect(byName('全部收起')).toBeTruthy()
    cleanup()
    // collapseAll already allCollapsed (every folder folded): still present, enabled.
    renderHeader({ collapseAll: { allCollapsed: true, toggle: () => {} } as never })
    expect(byName('全部展开')).toBeTruthy()
    expect(byName('全部收起')).toBeTruthy()
    cleanup()
    // No foldAllFolders handler wired (e.g. isolated header): buttons still shown, never disabled.
    renderHeader({ foldAllFolders: undefined })
    expect(byName('全部展开').hasAttribute('disabled')).toBe(false)
    expect(byName('全部收起').hasAttribute('disabled')).toBe(false)
  })
})
