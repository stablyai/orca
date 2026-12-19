// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ContextMenu, ContextMenuTrigger } from '@/components/ui/context-menu'
import type { BrowserWorkspace } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import { BrowserTabContextMenu } from './BrowserTabContextMenu'

vi.mock('../pane-actions/tab-move-to-pane-column', () => ({
  canMoveTabToNewPaneColumn: () => true,
  moveTabToNewPaneColumn: vi.fn()
}))

vi.mock('../pane-actions/tab-window-menu-model', () => ({
  useTabWindowMenuModel: () => null
}))

function makeBrowserTab(overrides: Partial<BrowserWorkspace> = {}): BrowserWorkspace {
  return {
    id: 'browser-tab-1',
    worktreeId: 'wt-1',
    url: 'https://mail.google.com/mail/u/0/#inbox',
    title: 'Gmail',
    faviconUrl: null,
    loadError: null,
    loading: false,
    canGoBack: false,
    canGoForward: false,
    createdAt: 1,
    activePageId: 'page-1',
    pageIds: ['page-1'],
    ...overrides
  }
}

function renderOpenMenu(
  overrides: Partial<React.ComponentProps<typeof BrowserTabContextMenu>> = {}
) {
  const props: React.ComponentProps<typeof BrowserTabContextMenu> = {
    tab: makeBrowserTab(),
    unifiedTabId: 'unified-1',
    groupId: 'group-1',
    isPinned: false,
    hasTabsToLeft: true,
    hasTabsToRight: true,
    showAudioControl: false,
    audioMuted: false,
    toggleAudioMutedLabel: 'Mute',
    onToggleAudioMuted: vi.fn(),
    onDuplicate: vi.fn(),
    onTogglePin: vi.fn(),
    onClose: vi.fn(),
    onCloseToLeft: vi.fn(),
    onCloseToRight: vi.fn(),
    onCloseOthers: vi.fn(),
    onOpenExternally: vi.fn(),
    ...overrides
  }

  return render(
    <ContextMenu open>
      <ContextMenuTrigger>Gmail</ContextMenuTrigger>
      <BrowserTabContextMenu {...props} />
    </ContextMenu>
  )
}

function readMenuChildren(): (
  | { kind: 'item'; label: string; disabled: boolean }
  | { kind: 'separator' }
)[] {
  const menu = document.body.querySelector('[role="menu"]')
  if (!menu) {
    throw new Error('Expected open context menu')
  }
  return Array.from(menu.children)
    .map((el) => {
      const role = el.getAttribute('role')
      if (role === 'separator') {
        return { kind: 'separator' as const }
      }
      if (role === 'menuitem') {
        return {
          kind: 'item' as const,
          label: el.textContent?.trim() ?? '',
          disabled: el.hasAttribute('data-disabled') || el.getAttribute('aria-disabled') === 'true'
        }
      }
      return null
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
}

afterEach(() => {
  cleanup()
})

describe('BrowserTabContextMenu', () => {
  it('renders the 6 minimal items in order with a single divider and no Copy Tab ID or Close split pane', () => {
    renderOpenMenu()
    const entries = readMenuChildren()

    expect(entries).toEqual([
      { kind: 'item', label: 'Move to split', disabled: false },
      { kind: 'item', label: 'Pin', disabled: false },
      { kind: 'item', label: 'Duplicate', disabled: false },
      { kind: 'item', label: 'Open in browser', disabled: false },
      { kind: 'separator' },
      { kind: 'item', label: 'Close', disabled: false },
      { kind: 'item', label: 'Close Multiple', disabled: false }
    ])
  })

  it('places Mute/Unmute directly below Pin/Unpin when showAudioControl is true', () => {
    renderOpenMenu({
      showAudioControl: true,
      audioMuted: false,
      toggleAudioMutedLabel: 'Mute'
    })
    expect(
      readMenuChildren()
        .filter((e) => e.kind === 'item')
        .map((e) => e.label)
    ).toEqual([
      'Move to split',
      'Pin',
      'Mute',
      'Duplicate',
      'Open in browser',
      'Close',
      'Close Multiple'
    ])

    cleanup()
    renderOpenMenu({
      isPinned: true,
      showAudioControl: true,
      audioMuted: true,
      toggleAudioMutedLabel: 'Unmute'
    })
    expect(
      readMenuChildren()
        .filter((e) => e.kind === 'item')
        .map((e) => e.label)
    ).toEqual([
      'Move to split',
      'Unpin',
      'Unmute',
      'Duplicate',
      'Open in browser',
      'Close',
      'Close Multiple'
    ])
  })

  it('keeps Close and Close Multiple enabled for a single pinned tab and disables Open in browser for a blank URL', () => {
    renderOpenMenu({
      tab: makeBrowserTab({ url: 'about:blank' }),
      isPinned: true,
      hasTabsToLeft: false,
      hasTabsToRight: false
    })
    const items = readMenuChildren().filter((e) => e.kind === 'item')
    const byLabel = Object.fromEntries(items.map((item) => [item.label, item.disabled]))

    expect(byLabel['Close']).toBe(false)
    expect(byLabel['Close Multiple']).toBe(false)
    expect(byLabel['Open in browser']).toBe(true)
    expect(byLabel['Unpin']).toBe(false)
    expect(byLabel['Duplicate']).toBe(false)
  })
})
