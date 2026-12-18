import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TabGroupLayoutNode } from '../../../../../shared/workspace-layout/tab-groups/tab-types'

const {
  mockCancelBrowserFocusRequest,
  mockRequestBrowserFocus,
  mockRequestNativeChatComposerFocus,
  mockFocusTerminalTabSurface,
  mockGetTabGroupBodyElement,
  mockStoreState
} = vi.hoisted(() => {
  const mockStoreState: { current: Record<string, unknown> } = { current: {} }
  return {
    mockCancelBrowserFocusRequest: vi.fn(),
    mockRequestBrowserFocus: vi.fn(),
    mockRequestNativeChatComposerFocus: vi.fn(),
    mockFocusTerminalTabSurface: vi.fn(),
    mockGetTabGroupBodyElement: vi.fn(),
    mockStoreState
  }
})

vi.mock('@/components/browser-pane/host-guest/input/browser-focus', () => ({
  cancelBrowserFocusRequest: mockCancelBrowserFocusRequest,
  requestBrowserFocus: mockRequestBrowserFocus
}))
vi.mock('@/components/native-chat/composer/focus/native-chat-composer-focus-intent', () => ({
  requestNativeChatComposerFocus: mockRequestNativeChatComposerFocus
}))
vi.mock('@/components/terminal-pane/input/focus/focus-terminal-tab-surface', () => ({
  focusTerminalTabSurface: mockFocusTerminalTabSurface
}))
vi.mock('@/components/tab-group/drag/tab-group-panel-split-target', () => ({
  getTabGroupBodyElement: mockGetTabGroupBodyElement
}))
vi.mock('@/lib/agent-session/open/bot-thread-open-lifecycle', () => ({
  cancelPendingBotThreadOpen: vi.fn()
}))
vi.mock('@/lib/agent-session/open/chat-open-intent', () => ({
  cancelPendingChatOpen: vi.fn()
}))
vi.mock('@/store/index', () => ({
  useAppStore: {
    getState: () => mockStoreState.current
  }
}))

import {
  focusTabGroupInDirection,
  resolveHorizontalSplitFocusEligibility,
  resolveHorizontalTabGroupId
} from './tab-group-focus'

const groups = (...ids: string[]) => ids.map((id) => ({ id }))
const activeGroupIds = (groupId: string): Record<string, string> => ({ wt1: groupId })

describe('resolveHorizontalTabGroupId', () => {
  it('returns null when there is only one live group or only a vertical split', () => {
    expect(
      resolveHorizontalTabGroupId({
        layout: { type: 'leaf', groupId: 'g1' },
        groups: groups('g1'),
        activeGroupId: 'g1',
        direction: 'right'
      })
    ).toBeNull()

    const verticalOnly: TabGroupLayoutNode = {
      type: 'split',
      direction: 'vertical',
      first: { type: 'leaf', groupId: 'top' },
      second: { type: 'leaf', groupId: 'bottom' }
    }
    expect(
      resolveHorizontalTabGroupId({
        layout: verticalOnly,
        groups: groups('top', 'bottom'),
        activeGroupId: 'top',
        direction: 'right'
      })
    ).toBeNull()
    expect(
      resolveHorizontalTabGroupId({
        layout: verticalOnly,
        groups: groups('top', 'bottom'),
        activeGroupId: 'bottom',
        direction: 'left'
      })
    ).toBeNull()
  })

  it('navigates left and right across a two-column split and stops at outer edges', () => {
    const layout: TabGroupLayoutNode = {
      type: 'split',
      direction: 'horizontal',
      first: { type: 'leaf', groupId: 'left' },
      second: { type: 'leaf', groupId: 'right' }
    }
    const live = groups('left', 'right')

    expect(
      resolveHorizontalTabGroupId({
        layout,
        groups: live,
        activeGroupId: 'left',
        direction: 'right'
      })
    ).toBe('right')
    expect(
      resolveHorizontalTabGroupId({
        layout,
        groups: live,
        activeGroupId: 'right',
        direction: 'left'
      })
    ).toBe('left')
    expect(
      resolveHorizontalTabGroupId({
        layout,
        groups: live,
        activeGroupId: 'left',
        direction: 'left'
      })
    ).toBeNull()
    expect(
      resolveHorizontalTabGroupId({
        layout,
        groups: live,
        activeGroupId: 'right',
        direction: 'right'
      })
    ).toBeNull()
  })

  it('steps column by column across a three-column horizontal split', () => {
    const layout: TabGroupLayoutNode = {
      type: 'split',
      direction: 'horizontal',
      first: { type: 'leaf', groupId: 'left' },
      second: {
        type: 'split',
        direction: 'horizontal',
        first: { type: 'leaf', groupId: 'middle' },
        second: { type: 'leaf', groupId: 'right' }
      }
    }
    const live = groups('left', 'middle', 'right')

    expect(
      resolveHorizontalTabGroupId({
        layout,
        groups: live,
        activeGroupId: 'left',
        direction: 'right'
      })
    ).toBe('middle')
    expect(
      resolveHorizontalTabGroupId({
        layout,
        groups: live,
        activeGroupId: 'middle',
        direction: 'right'
      })
    ).toBe('right')
    expect(
      resolveHorizontalTabGroupId({
        layout,
        groups: live,
        activeGroupId: 'right',
        direction: 'left'
      })
    ).toBe('middle')
    expect(
      resolveHorizontalTabGroupId({
        layout,
        groups: live,
        activeGroupId: 'middle',
        direction: 'left'
      })
    ).toBe('left')
  })

  it('prefers the vertically aligned neighbor across nested splits and prunes stale leaves', () => {
    const asymmetric: TabGroupLayoutNode = {
      type: 'split',
      direction: 'horizontal',
      first: { type: 'leaf', groupId: 'left' },
      second: {
        type: 'split',
        direction: 'vertical',
        first: { type: 'leaf', groupId: 'stale' },
        second: {
          type: 'split',
          direction: 'vertical',
          first: { type: 'leaf', groupId: 'top-right' },
          second: { type: 'leaf', groupId: 'bottom-right' }
        }
      }
    }
    const asymmetricLive = groups('left', 'top-right', 'bottom-right')

    expect(
      resolveHorizontalTabGroupId({
        layout: asymmetric,
        groups: asymmetricLive,
        activeGroupId: 'left',
        direction: 'right'
      })
    ).toBe('top-right')
    expect(
      resolveHorizontalTabGroupId({
        layout: asymmetric,
        groups: asymmetricLive,
        activeGroupId: 'bottom-right',
        direction: 'left'
      })
    ).toBe('left')

    const grid: TabGroupLayoutNode = {
      type: 'split',
      direction: 'horizontal',
      first: {
        type: 'split',
        direction: 'vertical',
        first: { type: 'leaf', groupId: 'top-left' },
        second: { type: 'leaf', groupId: 'bottom-left' }
      },
      second: {
        type: 'split',
        direction: 'vertical',
        first: { type: 'leaf', groupId: 'top-right' },
        second: { type: 'leaf', groupId: 'bottom-right' }
      }
    }
    const gridLive = groups('top-left', 'bottom-left', 'top-right', 'bottom-right')

    expect(
      resolveHorizontalTabGroupId({
        layout: grid,
        groups: gridLive,
        activeGroupId: 'top-left',
        direction: 'right'
      })
    ).toBe('top-right')
    expect(
      resolveHorizontalTabGroupId({
        layout: grid,
        groups: gridLive,
        activeGroupId: 'bottom-left',
        direction: 'right'
      })
    ).toBe('bottom-right')
    expect(
      resolveHorizontalTabGroupId({
        layout: grid,
        groups: gridLive,
        activeGroupId: 'bottom-right',
        direction: 'left'
      })
    ).toBe('bottom-left')
  })

  it('uses rendered split ratios beyond the drag limits when picking the aligned neighbor', () => {
    const layout: TabGroupLayoutNode = {
      type: 'split',
      direction: 'horizontal',
      first: {
        type: 'split',
        direction: 'vertical',
        ratio: 0.97,
        first: { type: 'leaf', groupId: 'a' },
        second: { type: 'leaf', groupId: 'b' }
      },
      second: {
        type: 'split',
        direction: 'vertical',
        ratio: 0.99,
        first: { type: 'leaf', groupId: 'c' },
        second: { type: 'leaf', groupId: 'd' }
      }
    }

    // b spans 0.97-1, overlapping c by 0.02 and d by 0.01.
    expect(
      resolveHorizontalTabGroupId({
        layout,
        groups: groups('a', 'b', 'c', 'd'),
        activeGroupId: 'b',
        direction: 'right'
      })
    ).toBe('c')
  })

  it('falls back to the leftmost or rightmost group when activeGroupId is missing', () => {
    const layout: TabGroupLayoutNode = {
      type: 'split',
      direction: 'horizontal',
      first: { type: 'leaf', groupId: 'left' },
      second: { type: 'leaf', groupId: 'right' }
    }
    const live = groups('left', 'right')

    expect(
      resolveHorizontalTabGroupId({
        layout,
        groups: live,
        activeGroupId: 'gone',
        direction: 'left'
      })
    ).toBe('left')
    expect(
      resolveHorizontalTabGroupId({
        layout,
        groups: live,
        activeGroupId: undefined,
        direction: 'right'
      })
    ).toBe('right')
  })
})

describe('resolveHorizontalSplitFocusEligibility', () => {
  it('reports false for single-group and vertical-only layouts, and directional eligibility for horizontal splits', () => {
    expect(
      resolveHorizontalSplitFocusEligibility({
        layout: { type: 'leaf', groupId: 'g1' },
        groups: groups('g1'),
        activeGroupId: 'g1'
      })
    ).toEqual({ hasHorizontalSplit: false, canFocusLeft: false, canFocusRight: false })

    expect(
      resolveHorizontalSplitFocusEligibility({
        layout: {
          type: 'split',
          direction: 'vertical',
          first: { type: 'leaf', groupId: 'top' },
          second: { type: 'leaf', groupId: 'bottom' }
        },
        groups: groups('top', 'bottom'),
        activeGroupId: 'top'
      })
    ).toEqual({ hasHorizontalSplit: false, canFocusLeft: false, canFocusRight: false })

    const threeColumn: TabGroupLayoutNode = {
      type: 'split',
      direction: 'horizontal',
      first: { type: 'leaf', groupId: 'left' },
      second: {
        type: 'split',
        direction: 'horizontal',
        first: { type: 'leaf', groupId: 'middle' },
        second: { type: 'leaf', groupId: 'right' }
      }
    }
    const live = groups('left', 'middle', 'right')

    expect(
      resolveHorizontalSplitFocusEligibility({
        layout: threeColumn,
        groups: live,
        activeGroupId: 'left'
      })
    ).toEqual({ hasHorizontalSplit: true, canFocusLeft: false, canFocusRight: true })
    expect(
      resolveHorizontalSplitFocusEligibility({
        layout: threeColumn,
        groups: live,
        activeGroupId: 'middle'
      })
    ).toEqual({ hasHorizontalSplit: true, canFocusLeft: true, canFocusRight: true })
    expect(
      resolveHorizontalSplitFocusEligibility({
        layout: threeColumn,
        groups: live,
        activeGroupId: 'right'
      })
    ).toEqual({ hasHorizontalSplit: true, canFocusLeft: true, canFocusRight: false })
  })
})

describe('focusTabGroupInDirection', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetTabGroupBodyElement.mockReturnValue(null)
  })

  function installFakeDocument(): {
    blurSpy: ReturnType<typeof vi.fn<() => void>>
    restore: () => void
  } {
    const previousDocument = globalThis.document
    const previousHTMLElement = globalThis.HTMLElement
    const blurSpy = vi.fn<() => void>()
    class FakeHTMLElement {
      blur = blurSpy
      focus = vi.fn<() => void>()
    }
    if (previousHTMLElement === undefined) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal HTMLElement stub for node test environment.
      globalThis.HTMLElement = FakeHTMLElement as unknown as typeof HTMLElement
    }
    const activeEditor = Object.create(globalThis.HTMLElement.prototype)
    activeEditor.blur = blurSpy
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal document stub exposing only activeElement.
    globalThis.document = { activeElement: activeEditor } as unknown as Document
    return {
      blurSpy,
      restore: () => {
        globalThis.document = previousDocument
        globalThis.HTMLElement = previousHTMLElement
      }
    }
  }

  it('blurs the active editor element before requesting native chat composer focus', () => {
    const callOrder: string[] = []
    const { blurSpy, restore } = installFakeDocument()
    blurSpy.mockImplementation(() => callOrder.push('editor.blur'))
    mockRequestNativeChatComposerFocus.mockImplementation((tabId: string) =>
      callOrder.push(`composer.focus:${tabId}`)
    )

    try {
      const state = {
        activeGroupIdByWorktree: activeGroupIds('g-editor'),
        groupsByWorktree: {
          wt1: [
            { id: 'g-editor', activeTabId: 'tab-editor' },
            { id: 'g-chat', activeTabId: 'tab-chat' }
          ]
        },
        layoutByWorktree: {
          wt1: {
            type: 'split',
            direction: 'horizontal',
            first: { type: 'leaf', groupId: 'g-editor' },
            second: { type: 'leaf', groupId: 'g-chat' }
          }
        },
        unifiedTabsByWorktree: {
          wt1: [
            { id: 'tab-editor', groupId: 'g-editor', contentType: 'editor', entityId: 'file-1' },
            { id: 'tab-chat', groupId: 'g-chat', contentType: 'agent-session', entityId: 'chat-1' }
          ]
        },
        terminalLayoutsByTabId: {},
        focusGroup: vi.fn((wt: string, groupId: string) => {
          state.activeGroupIdByWorktree[wt] = groupId
        })
      }
      mockStoreState.current = state

      expect(focusTabGroupInDirection('wt1', 'right')).toBe(true)
      expect(callOrder).toEqual(['editor.blur', 'composer.focus:tab-chat'])
    } finally {
      restore()
    }
  })

  it('blurs the active editor before focusing a terminal tab and guards deferred terminal focus against newer navigation', () => {
    const callOrder: string[] = []
    const { blurSpy, restore } = installFakeDocument()
    blurSpy.mockImplementation(() => callOrder.push('editor.blur'))
    const capturedOptions: { shouldFocus?: () => boolean }[] = []
    mockFocusTerminalTabSurface.mockImplementation(
      (entityId: string, _leafId: string | null, opts?: { shouldFocus?: () => boolean }) => {
        callOrder.push(`terminal.focus:${entityId}`)
        capturedOptions.push(opts ?? {})
      }
    )

    try {
      const state = {
        activeGroupIdByWorktree: activeGroupIds('g-a'),
        groupsByWorktree: {
          wt1: [
            { id: 'g-a', activeTabId: 'tab-a' },
            { id: 'g-term', activeTabId: 'tab-term' },
            { id: 'g-c', activeTabId: 'tab-c' }
          ]
        },
        layoutByWorktree: {
          wt1: {
            type: 'split',
            direction: 'horizontal',
            first: { type: 'leaf', groupId: 'g-a' },
            second: {
              type: 'split',
              direction: 'horizontal',
              first: { type: 'leaf', groupId: 'g-term' },
              second: { type: 'leaf', groupId: 'g-c' }
            }
          }
        },
        unifiedTabsByWorktree: {
          wt1: [
            { id: 'tab-a', groupId: 'g-a', contentType: 'editor', entityId: 'file-a' },
            { id: 'tab-term', groupId: 'g-term', contentType: 'terminal', entityId: 'term-1' },
            { id: 'tab-c', groupId: 'g-c', contentType: 'editor', entityId: 'file-c' }
          ]
        },
        terminalLayoutsByTabId: { 'term-1': { activeLeafId: 'leaf-1' } },
        focusGroup: vi.fn((wt: string, groupId: string) => {
          state.activeGroupIdByWorktree[wt] = groupId
        })
      }
      mockStoreState.current = state

      // First press: A -> terminal B.
      expect(focusTabGroupInDirection('wt1', 'right')).toBe(true)
      expect(callOrder).toEqual(['editor.blur', 'terminal.focus:term-1'])
      expect(capturedOptions[0]?.shouldFocus?.()).toBe(true)

      // Rapid second press before terminal B's deferred rAF finishes: B -> editor C.
      expect(focusTabGroupInDirection('wt1', 'right')).toBe(true)
      expect(state.activeGroupIdByWorktree.wt1).toBe('g-c')
      expect(capturedOptions[0]?.shouldFocus?.()).toBe(false)
    } finally {
      restore()
    }
  })

  it('restores browser webview focus when a browser-sourced shortcut hits the outer horizontal edge', () => {
    const state = {
      activeGroupIdByWorktree: activeGroupIds('g-right'),
      groupsByWorktree: {
        wt1: [
          { id: 'g-left', activeTabId: 'tab-left' },
          { id: 'g-right', activeTabId: 'tab-browser' }
        ]
      },
      layoutByWorktree: {
        wt1: {
          type: 'split',
          direction: 'horizontal',
          first: { type: 'leaf', groupId: 'g-left' },
          second: { type: 'leaf', groupId: 'g-right' }
        }
      },
      unifiedTabsByWorktree: {
        wt1: [
          { id: 'tab-left', groupId: 'g-left', contentType: 'terminal', entityId: 'term-1' },
          { id: 'tab-browser', groupId: 'g-right', contentType: 'browser', entityId: 'bw-1' }
        ]
      },
      browserTabsByWorktree: {
        wt1: [{ id: 'bw-1', activePageId: 'page-9' }]
      },
      browserPagesByWorkspace: {
        'bw-1': [{ id: 'page-9', url: 'https://example.com' }]
      },
      terminalLayoutsByTabId: {},
      focusGroup: vi.fn()
    }
    mockStoreState.current = state

    expect(focusTabGroupInDirection('wt1', 'right', { sourceBrowserPageId: 'page-9' })).toBe(true)
    expect(state.focusGroup).not.toHaveBeenCalled()
    expect(mockRequestBrowserFocus).toHaveBeenCalledWith({
      pageId: 'page-9',
      target: 'webview'
    })
  })

  it('focuses the modified side when the target editor shows a diff', () => {
    const { restore } = installFakeDocument()
    const originalInput = { focus: vi.fn() }
    const modifiedInput = { focus: vi.fn() }
    // The generic editor selector would match the read-only original side first.
    mockGetTabGroupBodyElement.mockReturnValue({
      querySelector: (selector: string) =>
        selector.includes('.editor.modified') ? modifiedInput : originalInput
    })
    try {
      mockStoreState.current = {
        activeGroupIdByWorktree: activeGroupIds('g-left'),
        groupsByWorktree: {
          wt1: [
            { id: 'g-left', activeTabId: 'tab-left' },
            { id: 'g-diff', activeTabId: 'tab-diff' }
          ]
        },
        layoutByWorktree: {
          wt1: {
            type: 'split',
            direction: 'horizontal',
            first: { type: 'leaf', groupId: 'g-left' },
            second: { type: 'leaf', groupId: 'g-diff' }
          }
        },
        unifiedTabsByWorktree: {
          wt1: [
            { id: 'tab-left', groupId: 'g-left', contentType: 'terminal', entityId: 'term-1' },
            { id: 'tab-diff', groupId: 'g-diff', contentType: 'diff', entityId: 'diff-1' }
          ]
        },
        terminalLayoutsByTabId: {},
        focusGroup: vi.fn()
      }

      expect(focusTabGroupInDirection('wt1', 'right')).toBe(true)
      expect(modifiedInput.focus).toHaveBeenCalledTimes(1)
      expect(originalInput.focus).not.toHaveBeenCalled()
    } finally {
      restore()
    }
  })

  it('hands focus back to the source browser page when its neighbor group closed before the chord arrived', () => {
    const state = {
      activeGroupIdByWorktree: activeGroupIds('g-right'),
      groupsByWorktree: { wt1: [{ id: 'g-right', activeTabId: 'tab-browser' }] },
      layoutByWorktree: { wt1: { type: 'leaf', groupId: 'g-right' } },
      unifiedTabsByWorktree: {
        wt1: [{ id: 'tab-browser', groupId: 'g-right', contentType: 'browser', entityId: 'bw-1' }]
      },
      browserTabsByWorktree: { wt1: [{ id: 'bw-1', activePageId: 'page-9' }] },
      browserPagesByWorkspace: { 'bw-1': [{ id: 'page-9', url: 'https://example.com' }] },
      terminalLayoutsByTabId: {},
      focusGroup: vi.fn()
    }
    mockStoreState.current = state

    expect(focusTabGroupInDirection('wt1', 'left', { sourceBrowserPageId: 'page-9' })).toBe(true)
    expect(mockRequestBrowserFocus).toHaveBeenCalledWith({ pageId: 'page-9', target: 'webview' })
  })

  it('withdraws the previous browser focus request once split navigation moves past that page', () => {
    const state = {
      activeGroupIdByWorktree: activeGroupIds('g-a'),
      groupsByWorktree: {
        wt1: [
          { id: 'g-a', activeTabId: 'tab-a' },
          { id: 'g-b', activeTabId: 'tab-b' },
          { id: 'g-c', activeTabId: 'tab-c' }
        ]
      },
      layoutByWorktree: {
        wt1: {
          type: 'split',
          direction: 'horizontal',
          first: { type: 'leaf', groupId: 'g-a' },
          second: {
            type: 'split',
            direction: 'horizontal',
            first: { type: 'leaf', groupId: 'g-b' },
            second: { type: 'leaf', groupId: 'g-c' }
          }
        }
      },
      unifiedTabsByWorktree: {
        wt1: [
          { id: 'tab-a', groupId: 'g-a', contentType: 'editor', entityId: 'file-a' },
          { id: 'tab-b', groupId: 'g-b', contentType: 'browser', entityId: 'bw-b' },
          { id: 'tab-c', groupId: 'g-c', contentType: 'editor', entityId: 'file-c' }
        ]
      },
      browserTabsByWorktree: { wt1: [{ id: 'bw-b', activePageId: 'page-b' }] },
      browserPagesByWorkspace: { 'bw-b': [{ id: 'page-b', url: 'about:blank' }] },
      terminalLayoutsByTabId: {},
      focusGroup: vi.fn((worktreeId: string, groupId: string) => {
        state.activeGroupIdByWorktree = { [worktreeId]: groupId }
      })
    }
    mockStoreState.current = state

    expect(focusTabGroupInDirection('wt1', 'right')).toBe(true)
    expect(mockRequestBrowserFocus).toHaveBeenCalledWith({
      pageId: 'page-b',
      target: 'address-bar'
    })
    expect(mockCancelBrowserFocusRequest).not.toHaveBeenCalledWith('page-b')

    expect(focusTabGroupInDirection('wt1', 'right')).toBe(true)
    expect(state.activeGroupIdByWorktree.wt1).toBe('g-c')
    expect(mockCancelBrowserFocusRequest).toHaveBeenCalledWith('page-b')
  })
})
