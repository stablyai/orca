// Perf contract for STA-31941 (introduced by #75303): SimpleWorkspaceRow subscribed directly to
// useSharedNow(30_000), re-rendering every mounted row every 30 s regardless of whether its age
// changed or it even had a timestamp, and useInactiveFolds subscribed to useSharedNow(60_000),
// rebuilding section arrays every minute even when nothing crossed the 48 h inactivity cutoff.
// Reverting either fix fails the tick render counts, section identity check, or hidden timer count.
import { createElement, type ReactNode } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentSpinnerActiveContext } from '../../agents/presentation/agent-spinner-visibility'
import type {
  Section,
  WorkspaceListItem,
  Worktree
} from '../../worktree/workspace-list/workspace-list-types'
import { INACTIVE_AFTER_MS } from './simple-workspace-fold'
import type * as SimpleWorkspaceFold from './simple-workspace-fold'

const { workspaceActivityAtSpy, splitInactiveWorkspacesSpy } = vi.hoisted(() => ({
  workspaceActivityAtSpy: vi.fn(),
  splitInactiveWorkspacesSpy: vi.fn()
}))

vi.mock('../../components/motion/css-transition', () => ({
  MotionView: 'View',
  cssTransition: () => ({})
}))
vi.mock('./simple-workspace-fold', async (importOriginal) => {
  const actual = await importOriginal<typeof SimpleWorkspaceFold>()
  workspaceActivityAtSpy.mockImplementation(actual.workspaceActivityAt)
  splitInactiveWorkspacesSpy.mockImplementation(actual.splitInactiveWorkspaces)
  return {
    ...actual,
    workspaceActivityAt: workspaceActivityAtSpy,
    splitInactiveWorkspaces: splitInactiveWorkspacesSpy
  }
})

vi.mock('react-native', async () => {
  const { createElement } = await import('react')
  return {
    AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) },
    Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
    Pressable: ({ children, ...props }: { children?: unknown }) =>
      createElement(
        'PressableHost',
        props,
        typeof children === 'function' ? children({ pressed: false }) : children
      ),
    StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
    Text: 'Text',
    View: 'View'
  }
})

vi.mock('lucide-react-native', () => ({
  ChevronDown: 'ChevronDown',
  ChevronRight: 'ChevronRight',
  Eye: 'Eye',
  EyeOff: 'EyeOff',
  Pin: 'Pin',
  PinOff: 'PinOff'
}))

vi.mock('../../components/list/SwipeRowActions', () => ({
  SwipeRowActions: (props: {
    children: (
      guardPress: (fn: () => void) => () => void,
      guardDragRelease: (fn: () => void) => () => void
    ) => ReactNode
  }) =>
    props.children(
      (fn) => fn,
      (fn) => fn
    )
}))

vi.mock('../../agents/presentation/AgentSpinner', () => ({ AgentSpinner: () => null }))
vi.mock('../../components/feedback/FailedLabel', () => ({ FailedLabel: () => null }))
vi.mock('../../components/icons/MobileAgentIcon', () => ({ MobileAgentIcon: () => null }))
vi.mock('../../source-control/review/status/PrStateIcon', () => ({ PrStateIcon: () => null }))
vi.mock('../../worktree/row-presentation/WorktreeUnsavedName', () => ({
  WorktreeUnsavedName: () => null
}))
vi.mock('../../platform/haptics/haptics', () => ({ triggerMediumImpact: () => {} }))

import { SimpleWorkspaceRow } from './SimpleWorkspaceRow'
import { useInactiveFolds } from './use-simple-workspace-parts'

const BASE_NOW = Date.UTC(2026, 3, 1, 12, 0, 0)
const HOUR_MS = 60 * 60 * 1000
const noopPress = () => {}

function makeWorktree(id: string, overrides: Partial<Worktree> = {}): Worktree {
  return {
    worktreeId: id,
    repoId: 'repo-1',
    repo: 'orca',
    branch: `feat/${id}`,
    displayName: `Workspace ${id}`,
    path: `/tmp/${id}`,
    liveTerminalCount: 0,
    hasAttachedPty: false,
    unread: false,
    isPinned: false,
    linkedPR: null,
    isActive: false,
    ...overrides
  }
}

function makeItem(id: string, overrides: Partial<Worktree> = {}): WorkspaceListItem {
  return { row: makeWorktree(id, overrides), view: {} }
}

const isPressable = (node: ReactTestInstance) => String(node.type) === 'PressableHost'

let renderer: ReactTestRenderer | undefined

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
  workspaceActivityAtSpy.mockClear()
  splitInactiveWorkspacesSpy.mockClear()
  vi.useRealTimers()
})

describe('SimpleWorkspaceRow clock perf contract', () => {
  it('re-renders 0 of 50 rows on 30 s ticks while updating changed ages and releasing the clock when hidden', () => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_NOW)

    // 1 fresh row (just now -> 1m after 60 s), 30 older rows (2h..31h), 19 timestamp-less rows.
    const rows: Worktree[] = [
      makeWorktree('fresh', { lastActivityAt: BASE_NOW }),
      ...Array.from({ length: 30 }, (_, index) =>
        makeWorktree(`old-${index}`, { lastActivityAt: BASE_NOW - (index + 2) * HOUR_MS })
      ),
      ...Array.from({ length: 19 }, (_, index) => makeWorktree(`notime-${index}`))
    ]

    const renderList = (active: boolean) =>
      createElement(
        AgentSpinnerActiveContext,
        { value: active },
        rows.map((item) =>
          createElement(SimpleWorkspaceRow, {
            key: item.worktreeId,
            item,
            view: {},
            status: 'inactive',
            computer: null,
            childrenNeedingYou: 0,
            onPress: noopPress
          })
        )
      )

    act(() => {
      renderer = create(renderList(true))
    })

    const initialActivityReads = workspaceActivityAtSpy.mock.calls.length
    expect(initialActivityReads).toBe(50)

    const freshPressable = () =>
      renderer!.root.find(
        (node) =>
          isPressable(node) && String(node.props.accessibilityLabel).startsWith('Workspace fresh')
      )
    const freshTexts = () =>
      freshPressable()
        .findAll((node) => String(node.type) === 'Text')
        .map((node) => node.children.join(''))
    expect(freshPressable().props.accessibilityLabel).toBe('Workspace fresh, orca, just now')
    expect(freshTexts()).toContain('just now')

    // Advance two 30 s ticks (60 s total): 0 SimpleWorkspaceRow bodies re-render.
    act(() => {
      vi.advanceTimersByTime(30_000)
    })
    expect(workspaceActivityAtSpy.mock.calls.length - initialActivityReads).toBe(0)

    act(() => {
      vi.advanceTimersByTime(30_000)
    })
    expect(workspaceActivityAtSpy.mock.calls.length - initialActivityReads).toBe(0)
    // Yet the fresh row's spoken and visible age both updated to 1m.
    expect(freshPressable().props.accessibilityLabel).toBe('Workspace fresh, orca, 1m')
    expect(freshTexts()).toContain('1m')

    // Hiding the tab releases the shared 30 s clock completely.
    expect(vi.getTimerCount()).toBe(1)
    act(() => {
      renderer!.update(renderList(false))
    })
    expect(vi.getTimerCount()).toBe(0)

    // Returning after 2 more minutes catches the fresh row up to 3m without re-rendering rows.
    act(() => {
      vi.advanceTimersByTime(120_000)
      renderer!.update(renderList(true))
    })
    expect(workspaceActivityAtSpy.mock.calls.length - initialActivityReads).toBe(0)
    expect(freshPressable().props.accessibilityLabel).toBe('Workspace fresh, orca, 3m')
    expect(freshTexts()).toContain('3m')
    expect(vi.getTimerCount()).toBe(1)

    // Timestamp-less rows alone never subscribe to the 30 s clock.
    act(() => {
      renderer!.update(
        createElement(
          AgentSpinnerActiveContext,
          { value: true },
          createElement(SimpleWorkspaceRow, {
            item: makeWorktree('no-stamp'),
            view: {},
            status: 'inactive',
            computer: null,
            childrenNeedingYou: 0,
            onPress: noopPress
          })
        )
      )
    })
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('useInactiveFolds clock perf contract', () => {
  it('keeps section identity across 60 s ticks until a workspace crosses the 48 h cutoff and stops ticking when none can', () => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_NOW)

    const sections: Section[] = [
      {
        key: 'repo-1',
        title: 'orca',
        data: [
          makeItem('active-1', { isActive: true, lastActivityAt: BASE_NOW }),
          makeItem('soon-parent', { lastActivityAt: BASE_NOW - INACTIVE_AFTER_MS - HOUR_MS }),
          {
            row: makeWorktree('soon-child', {
              lastActivityAt: BASE_NOW - INACTIVE_AFTER_MS + 60_000
            }),
            view: { lineageDepth: 1 }
          },
          makeItem('already-old', { lastActivityAt: BASE_NOW - INACTIVE_AFTER_MS - HOUR_MS })
        ]
      }
    ]

    let hostRenders = 0
    let latest: ReturnType<typeof useInactiveFolds> | null = null

    function Host(props: { sections: readonly Section[]; enabled: boolean }) {
      hostRenders += 1
      latest = useInactiveFolds(props.sections, props.enabled)
      return null
    }

    const renderHost = (
      active: boolean,
      enabled: boolean,
      nextSections: readonly Section[] = sections
    ) =>
      createElement(
        AgentSpinnerActiveContext,
        { value: active },
        createElement(Host, { sections: nextSections, enabled })
      )

    act(() => {
      renderer = create(renderHost(true, true))
    })

    expect(hostRenders).toBe(1)
    expect(latest!.sections[0]!.data.map((item) => item.row.worktreeId)).toEqual([
      'active-1',
      'soon-parent',
      'soon-child'
    ])
    const sectionsBeforeTick = latest!.sections
    const splitsBeforeTick = splitInactiveWorkspacesSpy.mock.calls.length

    // At +60 s, soon-child is at exact INACTIVE_AFTER_MS (strictly > required), so nothing crosses.
    act(() => {
      vi.advanceTimersByTime(60_000)
    })
    expect(hostRenders).toBe(1)
    expect(splitInactiveWorkspacesSpy.mock.calls.length - splitsBeforeTick).toBe(0)
    expect(latest!.sections).toBe(sectionsBeforeTick)

    // At +120 s, soon-child crosses 48 h: host re-renders once, folds the subtree, and stops
    // ticking because no further workspace can transition.
    act(() => {
      vi.advanceTimersByTime(60_000)
    })
    expect(hostRenders).toBe(2)
    expect(latest!.sections[0]!.data.map((item) => item.row.worktreeId)).toEqual(['active-1'])
    expect(vi.getTimerCount()).toBe(0)

    // Another minute does nothing.
    const sectionsAfterFold = latest!.sections
    act(() => {
      vi.advanceTimersByTime(60_000)
    })
    expect(hostRenders).toBe(2)
    expect(latest!.sections).toBe(sectionsAfterFold)

    // Disabled (searching) or hidden tab with a pending threshold holds 0 timers.
    const pendingSections: Section[] = [
      {
        key: 'repo-2',
        title: 'orca',
        data: [
          makeItem('active-2', { isActive: true, lastActivityAt: BASE_NOW }),
          makeItem('fresh-foldable', { lastActivityAt: BASE_NOW })
        ]
      }
    ]
    act(() => {
      renderer!.update(renderHost(true, false, pendingSections))
    })
    expect(vi.getTimerCount()).toBe(0)

    act(() => {
      renderer!.update(renderHost(false, true, pendingSections))
    })
    expect(vi.getTimerCount()).toBe(0)
  })
})
