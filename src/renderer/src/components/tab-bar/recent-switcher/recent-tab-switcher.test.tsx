// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installAppKeyboardRouter } from '@/lib/keyboard/app-keyboard-router'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import {
  workspaceIdentityOf,
  type WindowWorkspaceRef
} from '../../../../../shared/window-ownership/window-claims'
import type { OtherWindowTabOverview } from '../../../../../shared/window-ownership/window-ownership-contracts'
import type { Tab, TabGroup } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { buildRecentTabSwitcherModel } from './recent-tab-switching'
import RecentTabSwitcher from './RecentTabSwitcher'

const SHARED_WS = 'repo-shared::/work/app'
const REMOTE_HOST = 'runtime:env-remote' as const

function makeTab(id: string, overrides: Partial<Tab> = {}): Tab {
  return {
    id,
    entityId: id,
    groupId: 'group-local',
    worktreeId: SHARED_WS,
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    contentType: 'terminal',
    label: id,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 1,
    ...overrides
  }
}

function makeOtherTab(overrides: Partial<OtherWindowTabOverview> = {}): OtherWindowTabOverview {
  return {
    windowKey: 'tab-win-1',
    hostId: LOCAL_EXECUTION_HOST_ID,
    workspaceKey: SHARED_WS,
    tabId: 'remote-tab-1',
    entityId: 'remote-tab-1',
    groupId: 'group-popout',
    contentType: 'terminal',
    title: 'Other Tab',
    createdAt: 2,
    ...overrides
  }
}

function seedWorkspace(options: {
  tabs: Tab[]
  activeTabId: string
  hostId?: typeof LOCAL_EXECUTION_HOST_ID | typeof REMOTE_HOST
  mode?: 'mru' | 'sequential'
}): void {
  const hostId = options.hostId ?? LOCAL_EXECUTION_HOST_ID
  const group: TabGroup = {
    id: 'group-local',
    worktreeId: SHARED_WS,
    activeTabId: options.activeTabId,
    tabOrder: options.tabs.map((tab) => tab.id)
  }
  useAppStore.setState({
    activeView: 'terminal',
    activeWorktreeId: SHARED_WS,
    activeWorkspaceExecutionHostId: hostId,
    activeGroupIdByWorktree: { [SHARED_WS]: 'group-local' },
    groupsByWorktree: { [SHARED_WS]: [group] },
    unifiedTabsByWorktree: { [SHARED_WS]: options.tabs },
    activeTabId: options.activeTabId,
    activeTabType: 'terminal',
    settings: {
      ...getDefaultSettings('/tmp'),
      ctrlTabOrderMode: options.mode ?? 'sequential'
    }
  })
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('recent-tab-switching cross-window & cross-host behavior', () => {
  const initialState = useAppStore.getState()

  afterEach(() => {
    useAppStore.setState(initialState, true)
  })

  it('row 83: excludes same-key workspace tabs from another host and qualifies deduplication by host', () => {
    seedWorkspace({
      tabs: [makeTab('shared-tab-id', { executionHostId: LOCAL_EXECUTION_HOST_ID })],
      activeTabId: 'shared-tab-id',
      hostId: LOCAL_EXECUTION_HOST_ID,
      mode: 'sequential'
    })
    const otherTabs: OtherWindowTabOverview[] = [
      makeOtherTab({
        hostId: LOCAL_EXECUTION_HOST_ID,
        workspaceKey: SHARED_WS,
        tabId: 'local-popout-tab',
        entityId: 'local-popout-tab',
        title: 'Local Popout'
      }),
      makeOtherTab({
        hostId: REMOTE_HOST,
        workspaceKey: SHARED_WS,
        tabId: 'remote-twin-tab',
        entityId: 'remote-twin-tab',
        title: 'Remote Twin'
      }),
      // Duplicate of local popout tab on the same host should be deduplicated.
      makeOtherTab({
        hostId: LOCAL_EXECUTION_HOST_ID,
        workspaceKey: SHARED_WS,
        tabId: 'local-popout-tab',
        entityId: 'local-popout-tab',
        title: 'Local Popout Duplicate'
      })
    ]

    const model = buildRecentTabSwitcherModel(
      useAppStore.getState(),
      SHARED_WS,
      'sequential',
      otherTabs
    )

    expect(model).not.toBeNull()
    expect(model?.items.map((item) => item.tabId)).toEqual(['shared-tab-id', 'local-popout-tab'])
  })

  it('row 81: propagates real dirty state from other-window tabs and omits dirty when unknown without changing order', () => {
    seedWorkspace({
      tabs: [makeTab('local-1', { label: 'Local 1' })],
      activeTabId: 'local-1',
      hostId: LOCAL_EXECUTION_HOST_ID,
      mode: 'sequential'
    })
    const otherTabs: OtherWindowTabOverview[] = [
      makeOtherTab({
        tabId: 'dirty-editor',
        entityId: '/work/app/dirty.ts',
        contentType: 'editor',
        title: 'dirty.ts',
        isDirty: true
      }),
      makeOtherTab({
        tabId: 'clean-editor',
        entityId: '/work/app/clean.ts',
        contentType: 'editor',
        title: 'clean.ts',
        isDirty: false
      }),
      makeOtherTab({
        tabId: 'unknown-editor',
        entityId: '/work/app/unknown.ts',
        contentType: 'editor',
        title: 'unknown.ts'
      })
    ]

    const model = buildRecentTabSwitcherModel(
      useAppStore.getState(),
      SHARED_WS,
      'sequential',
      otherTabs
    )

    expect(model?.items.map((item) => item.tabId)).toEqual([
      'local-1',
      'dirty-editor',
      'clean-editor',
      'unknown-editor'
    ])
    expect(model?.items[1]?.isDirty).toBe(true)
    expect(model?.items[2]?.isDirty).toBe(false)
    expect(model?.items[3]?.isDirty).toBeUndefined()
  })
})

describe('RecentTabSwitcher cross-window interactions', () => {
  const initialState = useAppStore.getState()
  let originalApi: typeof window.api
  let nativeKeyDown: ((payload: { shiftKey: boolean }) => void) | null = null
  let nativeKeyUp: (() => void) | null = null
  let selectCalls: {
    ref: WindowWorkspaceRef
    options?: { focus?: boolean; tabId?: string }
  }[] = []
  let listOtherWindowTabsMock: ReturnType<
    typeof vi.fn<() => Promise<readonly OtherWindowTabOverview[]>>
  >

  beforeEach(() => {
    installAppKeyboardRouter(window)
    originalApi = window.api
    nativeKeyDown = null
    nativeKeyUp = null
    selectCalls = []
    listOtherWindowTabsMock = vi.fn<() => Promise<readonly OtherWindowTabOverview[]>>()

    Object.defineProperty(window, 'api', {
      configurable: true,
      writable: true,
      value: {
        ui: {
          onCtrlTabKeyDown: (cb: (payload: { shiftKey: boolean }) => void) => {
            nativeKeyDown = cb
            return () => {
              nativeKeyDown = null
            }
          },
          onCtrlTabKeyUp: (cb: () => void) => {
            nativeKeyUp = cb
            return () => {
              nativeKeyUp = null
            }
          }
        },
        ownership: {
          listOtherWindowTabs: listOtherWindowTabsMock,
          select: vi.fn(
            async (ref: WindowWorkspaceRef, options?: { focus?: boolean; tabId?: string }) => {
              selectCalls.push({ ref, options })
              return { ok: true }
            }
          )
        }
      }
    })
  })

  afterEach(() => {
    cleanup()
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
    useAppStore.setState(initialState, true)
    Object.defineProperty(window, 'api', {
      configurable: true,
      writable: true,
      value: originalApi
    })
  })

  it('row 83: filters listOtherWindowTabs by host and commits with the matched host even if active host changes', async () => {
    seedWorkspace({
      tabs: [makeTab('local-1', { executionHostId: REMOTE_HOST })],
      activeTabId: 'local-1',
      hostId: REMOTE_HOST,
      mode: 'sequential'
    })
    setWindowOwnershipSnapshot({
      claims: [],
      ownerByWorkspace: {},
      splitByWorkspace: {
        [workspaceIdentityOf(REMOTE_HOST, SHARED_WS)]: [
          { windowKey: 'tab-win-remote', tabIds: ['remote-popout'] }
        ]
      }
    })
    const pending = deferred<readonly OtherWindowTabOverview[]>()
    listOtherWindowTabsMock.mockReturnValue(pending.promise)

    render(<RecentTabSwitcher />)

    act(() => {
      nativeKeyDown?.({ shiftKey: false })
    })

    await act(async () => {
      pending.resolve([
        makeOtherTab({
          windowKey: 'tab-win-local',
          hostId: LOCAL_EXECUTION_HOST_ID,
          workspaceKey: SHARED_WS,
          tabId: 'local-twin-tab',
          entityId: 'local-twin-tab',
          title: 'Wrong Host Tab'
        }),
        makeOtherTab({
          windowKey: 'tab-win-remote',
          hostId: REMOTE_HOST,
          workspaceKey: SHARED_WS,
          tabId: 'remote-popout',
          entityId: 'remote-popout',
          title: 'Right Host Tab'
        })
      ])
      await pending.promise
    })

    // Simulate activeWorkspaceExecutionHostId mutating before commit.
    useAppStore.setState({ activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID })

    act(() => {
      nativeKeyUp?.()
    })

    expect(selectCalls).toEqual([
      {
        ref: { hostId: REMOTE_HOST, workspaceKey: SHARED_WS },
        options: { focus: true, tabId: 'remote-popout' }
      }
    ])
  })

  it('row 82 (native keyup): fast Ctrl release before reply arrives commits once without showing the overlay', async () => {
    seedWorkspace({
      tabs: [makeTab('local-1')],
      activeTabId: 'local-1',
      hostId: LOCAL_EXECUTION_HOST_ID,
      mode: 'sequential'
    })
    setWindowOwnershipSnapshot({
      claims: [],
      ownerByWorkspace: {},
      splitByWorkspace: {
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, SHARED_WS)]: [
          { windowKey: 'tab-win-1', tabIds: ['remote-tab-1'] }
        ]
      }
    })
    const pending = deferred<readonly OtherWindowTabOverview[]>()
    listOtherWindowTabsMock.mockReturnValue(pending.promise)

    render(<RecentTabSwitcher />)

    act(() => {
      nativeKeyDown?.({ shiftKey: false })
      nativeKeyUp?.()
    })

    expect(document.body.querySelector('[role="listbox"]')).toBeNull()

    await act(async () => {
      pending.resolve([makeOtherTab({ tabId: 'remote-tab-1', entityId: 'remote-tab-1' })])
      await pending.promise
    })

    expect(document.body.querySelector('[role="listbox"]')).toBeNull()
    expect(selectCalls).toEqual([
      {
        ref: { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: SHARED_WS },
        options: { focus: true, tabId: 'remote-tab-1' }
      }
    ])
  })

  it('row 82 (renderer keyup): fast Control keyup before reply arrives remembers release and commits without showing the overlay late', async () => {
    seedWorkspace({
      tabs: [makeTab('local-1')],
      activeTabId: 'local-1',
      hostId: LOCAL_EXECUTION_HOST_ID,
      mode: 'sequential'
    })
    setWindowOwnershipSnapshot({
      claims: [],
      ownerByWorkspace: {},
      splitByWorkspace: {
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, SHARED_WS)]: [
          { windowKey: 'tab-win-1', tabIds: ['remote-tab-1'] }
        ]
      }
    })
    const pending = deferred<readonly OtherWindowTabOverview[]>()
    listOtherWindowTabsMock.mockReturnValue(pending.promise)

    render(<RecentTabSwitcher />)

    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Tab',
          code: 'Tab',
          ctrlKey: true,
          bubbles: true,
          cancelable: true
        })
      )
      window.dispatchEvent(
        new KeyboardEvent('keyup', {
          key: 'Control',
          code: 'ControlLeft',
          ctrlKey: false,
          bubbles: true,
          cancelable: true
        })
      )
    })

    expect(document.body.querySelector('[role="listbox"]')).toBeNull()

    await act(async () => {
      pending.resolve([makeOtherTab({ tabId: 'remote-tab-1', entityId: 'remote-tab-1' })])
      await pending.promise
    })

    expect(document.body.querySelector('[role="listbox"]')).toBeNull()
    expect(selectCalls).toEqual([
      {
        ref: { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: SHARED_WS },
        options: { focus: true, tabId: 'remote-tab-1' }
      }
    ])
  })

  it('replays pending Tab steps against the complete list when local tabs exist (held Ctrl until reply)', async () => {
    seedWorkspace({
      tabs: [makeTab('tab-a', { label: 'Tab A' }), makeTab('tab-b', { label: 'Tab B' })],
      activeTabId: 'tab-a',
      hostId: LOCAL_EXECUTION_HOST_ID,
      mode: 'sequential'
    })
    setWindowOwnershipSnapshot({
      claims: [],
      ownerByWorkspace: {},
      splitByWorkspace: {
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, SHARED_WS)]: [
          { windowKey: 'tab-win-1', tabIds: ['tab-c'] }
        ]
      }
    })
    const pending = deferred<readonly OtherWindowTabOverview[]>()
    listOtherWindowTabsMock.mockReturnValue(pending.promise)

    render(<RecentTabSwitcher />)

    // First Tab highlights local Tab B immediately; second Tab before reply wraps locally while recording steps.
    act(() => {
      nativeKeyDown?.({ shiftKey: false })
    })
    const optionsAfterFirstTab = await screen.findAllByRole('option')
    expect(optionsAfterFirstTab).toHaveLength(2)
    expect(optionsAfterFirstTab[1]?.getAttribute('aria-selected')).toBe('true')

    act(() => {
      nativeKeyDown?.({ shiftKey: false })
    })
    const optionsAfterSecondTab = screen.getAllByRole('option')
    expect(optionsAfterSecondTab[0]?.getAttribute('aria-selected')).toBe('true')

    // Once the cross-window list arrives with Tab C, replaying two forward steps from A lands on C.
    await act(async () => {
      pending.resolve([makeOtherTab({ tabId: 'tab-c', entityId: 'tab-c', title: 'Tab C' })])
      await pending.promise
    })
    const optionsAfterReply = screen.getAllByRole('option')
    expect(optionsAfterReply).toHaveLength(3)
    expect(optionsAfterReply[2]?.getAttribute('aria-selected')).toBe('true')

    act(() => {
      nativeKeyUp?.()
    })
    expect(selectCalls).toEqual([
      {
        ref: { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: SHARED_WS },
        options: { focus: true, tabId: 'tab-c' }
      }
    ])
  })

  it('replays pending Tab steps against the complete list when Ctrl is released before reply with local tabs', async () => {
    seedWorkspace({
      tabs: [makeTab('tab-a', { label: 'Tab A' }), makeTab('tab-b', { label: 'Tab B' })],
      activeTabId: 'tab-a',
      hostId: LOCAL_EXECUTION_HOST_ID,
      mode: 'sequential'
    })
    setWindowOwnershipSnapshot({
      claims: [],
      ownerByWorkspace: {},
      splitByWorkspace: {
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, SHARED_WS)]: [
          { windowKey: 'tab-win-1', tabIds: ['tab-c'] }
        ]
      }
    })
    const pending = deferred<readonly OtherWindowTabOverview[]>()
    listOtherWindowTabsMock.mockReturnValue(pending.promise)

    render(<RecentTabSwitcher />)

    act(() => {
      nativeKeyDown?.({ shiftKey: false })
      nativeKeyDown?.({ shiftKey: false })
      nativeKeyUp?.()
    })

    expect(document.body.querySelector('[role="listbox"]')).toBeNull()

    await act(async () => {
      pending.resolve([makeOtherTab({ tabId: 'tab-c', entityId: 'tab-c', title: 'Tab C' })])
      await pending.promise
    })

    expect(document.body.querySelector('[role="listbox"]')).toBeNull()
    expect(selectCalls).toEqual([
      {
        ref: { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: SHARED_WS },
        options: { focus: true, tabId: 'tab-c' }
      }
    ])
  })
})
