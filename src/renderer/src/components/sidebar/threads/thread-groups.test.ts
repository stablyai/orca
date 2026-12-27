// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { createElement, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { ThreadList } from './ThreadList'
import {
  activeGroupedRowKey,
  buildGroupedThreadRows,
  threadGroupCollapseKey
} from './thread-groups'
import type { SidebarThread } from './thread-history'

const REPO_A: Repo = {
  id: 'repo-a',
  path: '/projects/repo-a',
  displayName: 'Repo A',
  badgeColor: 'var(--muted-foreground)',
  addedAt: 0
}

const REPO_B: Repo = {
  id: 'repo-b',
  path: '/projects/repo-b',
  displayName: 'Repo B',
  badgeColor: 'var(--muted-foreground)',
  addedAt: 0
}

function makeThread(index: number, repo: Repo = REPO_A): SidebarThread {
  const paneKey = `thread-${index}`
  const worktreeId = `${repo.id}-wt-${index}`
  return {
    paneKey,
    paneTitle: `Thread ${index}`,
    worktree: makeWorktree({
      id: worktreeId,
      repoId: repo.id,
      displayName: `wt-${index}`,
      branch: `wt-${index}`
    }),
    repo,
    tab: {
      id: `tab-${index}`,
      ptyId: null,
      worktreeId,
      title: 'codex',
      customTitle: null,
      color: null,
      sortOrder: index,
      createdAt: index
    },
    agentType: 'codex',
    currentAgentState: null,
    currentAgentEntry: null,
    responsePreview: '',
    latestTimestamp: 1000 - index,
    latestEvent: null,
    events: [],
    unread: false
  }
}

function mockScrollerGeometry(scroller: HTMLElement, getHeight: () => number): void {
  Object.defineProperty(scroller, 'clientWidth', {
    configurable: true,
    get: () => 280
  })
  Object.defineProperty(scroller, 'clientHeight', {
    configurable: true,
    get: getHeight
  })
  Object.defineProperty(scroller, 'scrollHeight', {
    configurable: true,
    get: () => {
      const virtualList = scroller.querySelector<HTMLElement>('[data-testid="virtualized-list"]')
      const listHeight = virtualList ? Number.parseFloat(virtualList.style.height) || 0 : 0
      return Math.max(getHeight(), listHeight)
    }
  })
  Object.defineProperty(scroller, 'scrollTo', {
    configurable: true,
    value: (optionsOrX?: ScrollToOptions | number, y?: number) => {
      const top = typeof optionsOrX === 'number' ? (y ?? 0) : (optionsOrX?.top ?? 0)
      scroller.scrollTop = Math.max(0, top)
      scroller.dispatchEvent(new Event('scroll'))
    }
  })
  const originalOffsetHeight = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    'offsetHeight'
  )?.get
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (
    this: HTMLElement
  ) {
    if (this.hasAttribute('data-index')) {
      return 44
    }
    return originalOffsetHeight ? originalOffsetHeight.call(this) : 0
  })
  const originalRect = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement
  ) {
    if (this === scroller) {
      const height = getHeight()
      return {
        x: 0,
        y: 0,
        top: 0,
        left: 0,
        right: 280,
        bottom: height,
        width: 280,
        height,
        toJSON: () => ({})
      }
    }
    if (this.dataset.testid === 'virtualized-list') {
      const height = Number.parseFloat(this.style.height) || 0
      const top = -scroller.scrollTop
      return {
        x: 0,
        y: top,
        top,
        left: 0,
        right: 280,
        bottom: top + height,
        width: 280,
        height,
        toJSON: () => ({})
      }
    }
    if (this.hasAttribute('data-index')) {
      return {
        x: 0,
        y: 0,
        top: 0,
        left: 0,
        right: 280,
        bottom: 44,
        width: 280,
        height: 44,
        toJSON: () => ({})
      }
    }
    return originalRect.call(this)
  })
}

function renderGroupedList({
  threads,
  initialCollapsed,
  selectedKey,
  externalButton = false,
  getViewportHeight = () => 220
}: {
  threads: readonly SidebarThread[]
  initialCollapsed: readonly string[]
  selectedKey?: string
  externalButton?: boolean
  getViewportHeight?: () => number
}) {
  const scrollerRef: { current: HTMLDivElement | null } = { current: null }
  const mockedScrollerRef: { current: HTMLDivElement | null } = { current: null }
  const toggleGroupRef: { current: ((key: string) => void) | null } = { current: null }
  const attachListRef = (node: HTMLDivElement | null) => {
    if (node && mockedScrollerRef.current !== node) {
      mockedScrollerRef.current = node
      mockScrollerGeometry(node, getViewportHeight)
    }
    scrollerRef.current = node
  }
  function Harness() {
    const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set(initialCollapsed))
    const toggle = (key: string) => {
      setCollapsed((prev) => {
        const next = new Set(prev)
        if (next.has(key)) {
          next.delete(key)
        } else {
          next.add(key)
        }
        return next
      })
    }
    toggleGroupRef.current = toggle
    return createElement(
      'div',
      null,
      externalButton
        ? createElement('button', { type: 'button', 'data-testid': 'external-button' }, 'Outside')
        : null,
      createElement(ThreadList, {
        threads,
        doneThreads: [],
        selectedKey,
        groupBy: 'project',
        collapsedGroups: collapsed,
        onToggleGroup: toggle,
        listRef: attachListRef,
        renderRow: (thread) =>
          createElement(
            'div',
            { key: thread.paneKey, 'data-thread-row': thread.paneKey },
            thread.paneTitle
          )
      })
    )
  }

  const view = render(createElement(Harness))
  if (!scrollerRef.current || !toggleGroupRef.current) {
    throw new Error('Expected ThreadList scroller element to mount')
  }
  return { ...view, scroller: scrollerRef.current, toggleGroup: toggleGroupRef.current }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('thread-groups collapsed active state and focus restoration', () => {
  it('marks collapsed headers containing the selected thread and maps activeGroupedRowKey across collapse/expand', () => {
    const threads = [makeThread(0, REPO_A), makeThread(1, REPO_A), makeThread(2, REPO_B)]
    const current = new Map(threads.map((thread) => [thread.paneKey, thread]))
    const collapseA = threadGroupCollapseKey('project', 'project:local:repo-a')

    const collapsedRows = buildGroupedThreadRows({
      orderedRows: threads,
      current,
      groupBy: 'project',
      collapsedGroups: new Set([collapseA]),
      selectedKey: 'thread-1',
      labels: { home: 'Home', fallback: 'Other' }
    })

    expect(collapsedRows[0]).toMatchObject({
      kind: 'group-header',
      key: 'group:project:local:repo-a',
      collapsed: true,
      containsSelected: true
    })
    expect(collapsedRows[1]).toMatchObject({
      kind: 'group-header',
      key: 'group:project:local:repo-b',
      collapsed: false,
      containsSelected: false
    })
    expect(activeGroupedRowKey(collapsedRows, 'thread-1')).toBe('group:project:local:repo-a')

    const expandedRows = buildGroupedThreadRows({
      orderedRows: threads,
      current,
      groupBy: 'project',
      collapsedGroups: new Set(),
      selectedKey: 'thread-1',
      labels: { home: 'Home', fallback: 'Other' }
    })
    expect(expandedRows[0]).toMatchObject({
      kind: 'group-header',
      collapsed: false,
      containsSelected: false
    })
    expect(activeGroupedRowKey(expandedRows, 'thread-1')).toBe('thread-1')
  })

  it('highlights a collapsed active group and reveals the active row again on expand without changing selectedKey', () => {
    const threads = [
      ...Array.from({ length: 55 }, (_, index) => makeThread(index, REPO_A)),
      ...Array.from({ length: 55 }, (_, index) => makeThread(100 + index, REPO_B))
    ]
    const collapseA = threadGroupCollapseKey('project', 'project:local:repo-a')
    const { container, scroller, toggleGroup } = renderGroupedList({
      threads,
      initialCollapsed: [],
      selectedKey: 'thread-45'
    })

    // Initial render reveals thread-45 and records it in VirtualizedList's revealedRef.
    expect(scroller.scrollTop).toBeGreaterThan(0)

    // Collapse group A while keeping the list virtualized via group B; header renders with active indicator.
    act(() => {
      toggleGroup(collapseA)
    })
    expect(container.querySelector('[data-testid="virtualized-list"]')).not.toBeNull()
    const collapsedHeader = container.querySelector<HTMLButtonElement>(
      `[data-thread-group-header="${collapseA}"]`
    )
    expect(collapsedHeader?.getAttribute('aria-expanded')).toBe('false')
    expect(collapsedHeader?.dataset.current).toBe('true')

    // Expand group A while scrolled to top with the same selectedKey; VirtualizedList must reveal thread-45.
    scroller.scrollTop = 0
    act(() => {
      collapsedHeader!.click()
    })

    expect(scroller.scrollTop).toBeGreaterThan(0)
    expect(container.querySelector('[data-thread-row="thread-45"]')).not.toBeNull()
  })

  it('restores keyboard focus to the group header across both expand and collapse over the 50-row virtualization threshold', () => {
    const threads = Array.from({ length: 50 }, (_, index) => makeThread(index, REPO_A))
    const collapseA = threadGroupCollapseKey('project', 'project:local:repo-a')
    const { container } = renderGroupedList({
      threads,
      initialCollapsed: [collapseA]
    })

    const initialHeader = container.querySelector<HTMLButtonElement>(
      `[data-thread-group-header="${collapseA}"]`
    )
    expect(initialHeader).not.toBeNull()
    expect(container.querySelector('[data-testid="virtualized-list"]')).toBeNull()

    // Focus the collapsed header and expand past the 50-row virtualization threshold.
    act(() => {
      initialHeader!.focus()
      initialHeader!.click()
    })

    expect(container.querySelector('[data-testid="virtualized-list"]')).not.toBeNull()
    const virtualizedHeader = container.querySelector<HTMLButtonElement>(
      `[data-thread-group-header="${collapseA}"]`
    )
    expect(virtualizedHeader).not.toBeNull()
    expect(virtualizedHeader).not.toBe(initialHeader)
    expect(virtualizedHeader?.getAttribute('aria-expanded')).toBe('true')
    expect(document.activeElement).toBe(virtualizedHeader)

    // Immediately toggling the focused virtualized header collapses back below the threshold and keeps focus.
    act(() => {
      virtualizedHeader!.click()
    })

    expect(container.querySelector('[data-testid="virtualized-list"]')).toBeNull()
    const collapsedAgainHeader = container.querySelector<HTMLButtonElement>(
      `[data-thread-group-header="${collapseA}"]`
    )
    expect(collapsedAgainHeader).not.toBeNull()
    expect(collapsedAgainHeader).not.toBe(virtualizedHeader)
    expect(collapsedAgainHeader?.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(collapsedAgainHeader)
  })

  it('does not steal focus if another element is focused before the virtualized header mounts', () => {
    const observers: { callback: ResizeObserverCallback; observer: ResizeObserver }[] = []
    class DeferredResizeObserver implements ResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        observers.push({ callback, observer: this })
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    vi.stubGlobal('ResizeObserver', DeferredResizeObserver)
    const rafCallbacks: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafCallbacks.push(cb)
      return rafCallbacks.length
    })
    vi.stubGlobal('cancelAnimationFrame', () => {})

    let viewportHeight = 0
    const threads = Array.from({ length: 50 }, (_, index) => makeThread(index, REPO_A))
    const collapseA = threadGroupCollapseKey('project', 'project:local:repo-a')
    const { container } = renderGroupedList({
      threads,
      initialCollapsed: [collapseA],
      externalButton: true,
      getViewportHeight: () => viewportHeight
    })

    const initialHeader = container.querySelector<HTMLButtonElement>(
      `[data-thread-group-header="${collapseA}"]`
    )
    const outsideButton = container.querySelector<HTMLButtonElement>(
      '[data-testid="external-button"]'
    )
    expect(initialHeader).not.toBeNull()
    expect(outsideButton).not.toBeNull()

    // Expand across threshold while viewport height is still 0 so virtualized rows have not mounted yet.
    act(() => {
      initialHeader!.focus()
      initialHeader!.click()
    })
    expect(container.querySelector(`[data-thread-group-header="${collapseA}"]`)).toBeNull()

    // User intentionally focuses another element before the virtualized header mounts.
    act(() => {
      outsideButton!.focus()
    })
    expect(document.activeElement).toBe(outsideButton)

    // Now the scroller reports non-zero height and the virtualized header mounts.
    viewportHeight = 220
    act(() => {
      for (const { callback, observer } of observers.splice(0)) {
        callback([], observer)
      }
      for (const cb of rafCallbacks.splice(0)) {
        cb(0)
      }
    })

    const mountedHeader = container.querySelector<HTMLButtonElement>(
      `[data-thread-group-header="${collapseA}"]`
    )
    expect(mountedHeader).not.toBeNull()
    expect(document.activeElement).toBe(outsideButton)
  })
})
