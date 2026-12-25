// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { Tab, TabGroup } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WindowOwnershipSnapshot
} from '../../../../../shared/window-ownership/window-claims'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'
import type { TabDragItemData } from './tab-drag-data'

const { callRuntimeRpc } = vi.hoisted(() => ({
  callRuntimeRpc: vi.fn()
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc
}))

import { dropTabOutsideWindow, tabDropHighlightSource } from './tab-window-drop'
import { useTabWindowDrag } from './use-tab-window-drag'

const REPO_ID = 'repo-1'
const WORKSPACE_A = `${REPO_ID}::/tmp/ws-a`
const WORKSPACE_B = `${REPO_ID}::/tmp/ws-b`
const GROUP_A = 'group-a'
const TAB_A = 'tab-a'

function makePointerEvent(args: {
  clientX: number
  clientY: number
  screenX: number
  screenY: number
}): PointerEvent {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dropOutsideWindow reads only pointerType and client/screen coordinates
  return {
    pointerType: 'mouse',
    clientX: args.clientX,
    clientY: args.clientY,
    screenX: args.screenX,
    screenY: args.screenY
  } as unknown as PointerEvent
}

function makeTabDragData(): TabDragItemData {
  return {
    kind: 'tab',
    worktreeId: WORKSPACE_A,
    groupId: GROUP_A,
    unifiedTabId: TAB_A,
    visibleTabId: TAB_A,
    tabType: 'terminal',
    label: 'Terminal 1'
  }
}

function makeTab(id: string, entityId: string, sortOrder: number): Tab {
  return {
    id,
    entityId,
    groupId: GROUP_A,
    worktreeId: WORKSPACE_A,
    contentType: 'terminal',
    label: id,
    customLabel: null,
    color: null,
    sortOrder,
    createdAt: 1
  }
}

function makeGroup(tabOrder: string[]): TabGroup {
  return {
    id: GROUP_A,
    worktreeId: WORKSPACE_A,
    activeTabId: tabOrder[0] ?? null,
    tabOrder
  }
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

describe('dropTabOutsideWindow', () => {
  const originalApi = window.api
  const originalInnerWidth = window.innerWidth
  const originalInnerHeight = window.innerHeight
  const originalStoreState = useAppStore.getState()

  beforeEach(() => {
    callRuntimeRpc.mockReset()
    callRuntimeRpc.mockResolvedValue({ ok: true, windowKey: 'win-new' })

    Object.defineProperty(window, 'innerWidth', { value: 1920, configurable: true })
    Object.defineProperty(window, 'innerHeight', { value: 1080, configurable: true })

    const repo: Repo = {
      id: REPO_ID,
      path: '/tmp/repo',
      displayName: 'repo',
      badgeColor: '#000000',
      addedAt: 1
    }
    useAppStore.setState({
      repos: [repo],
      worktreesByRepo: {
        [REPO_ID]: [
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: host resolution only reads id, repoId, path, and hostId from the worktree record
          {
            id: WORKSPACE_A,
            repoId: REPO_ID,
            path: '/tmp/ws-a',
            hostId: LOCAL_EXECUTION_HOST_ID
          } as (typeof originalStoreState.worktreesByRepo)[string][number]
        ]
      },
      groupsByWorktree: {
        [WORKSPACE_A]: [makeGroup([TAB_A, 'tab-2'])]
      },
      unifiedTabsByWorktree: {
        [WORKSPACE_A]: [makeTab(TAB_A, 'term-1', 0), makeTab('tab-2', 'term-2', 1)]
      }
    })
  })

  afterEach(() => {
    window.api = originalApi
    Object.defineProperty(window, 'innerWidth', { value: originalInnerWidth, configurable: true })
    Object.defineProperty(window, 'innerHeight', { value: originalInnerHeight, configurable: true })
    useAppStore.setState(originalStoreState, true)
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: false })
  })

  function installWindowApi(args: {
    dropTarget: (x: number, y: number) => Promise<string | null>
    windowKey?: string
    windowKind?: 'main' | 'workspace' | 'project' | 'bot' | 'tab'
  }) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tab window drop only reads window.api.ownership dropTarget and window identity
    window.api = {
      ownership: {
        dropTarget: args.dropTarget,
        windowKey: args.windowKey ?? MAIN_WINDOW_KEY,
        windowKind: args.windowKind ?? 'main'
      }
    } as unknown as typeof window.api
  }

  it('gets a window of its own only on the desktop, never over a window that cannot take it', async () => {
    // Window A (main) is maximized on display A (0..1920); Window B (win-b) is maximized on display B (1920..3840) owning workspace B.
    const snapshot: WindowOwnershipSnapshot = {
      claims: [
        {
          windowKey: 'win-b',
          claims: [
            { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WORKSPACE_B }
          ]
        }
      ],
      ownerByWorkspace: {
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, WORKSPACE_B)]: 'win-b'
      }
    }
    setWindowOwnershipSnapshot(snapshot, { hydrated: true })
    const dropTarget = vi.fn(async (x: number, y: number) =>
      x >= 1912 && x < 3848 && y >= -8 && y < 1048 ? 'win-b' : null
    )
    installWindowApi({ dropTarget })

    const dropAt = async (x: number): Promise<void> => {
      const event = makePointerEvent({ clientX: x, clientY: 400, screenX: x, screenY: 400 })
      expect(dropTabOutsideWindow(event, makeTabDragData())).not.toBe(false)
      await flushMicrotasks()
      expect(dropTarget).toHaveBeenLastCalledWith(x, 400)
    }
    await dropAt(2500)
    expect(callRuntimeRpc).not.toHaveBeenCalled()

    await dropAt(5000)
    expect(callRuntimeRpc).toHaveBeenCalledWith({ kind: 'local' }, 'window.claim', {
      item: {
        kind: 'tab',
        hostId: LOCAL_EXECUTION_HOST_ID,
        workspaceKey: WORKSPACE_A,
        tabId: TAB_A
      },
      dropPoint: { x: 5000, y: 400 },
      target: 'new-window',
      cause: 'user',
      select: true
    })
  })

  it('moves the tab into a same-workspace tab window when released near the shared monitor border', async () => {
    const snapshot: WindowOwnershipSnapshot = {
      claims: [
        {
          windowKey: 'win-tab-b',
          claims: [
            {
              kind: 'group',
              hostId: LOCAL_EXECUTION_HOST_ID,
              workspaceKey: WORKSPACE_A,
              groupId: 'group-popped'
            }
          ]
        }
      ],
      ownerByWorkspace: {}
    }
    setWindowOwnershipSnapshot(snapshot, { hydrated: true })
    const dropTarget = vi.fn(async (x: number, y: number) =>
      x >= 1912 && x < 3848 && y >= -8 && y < 1048 ? 'win-tab-b' : null
    )
    installWindowApi({ dropTarget })

    // Just past display A's edge, where the desktop would refuse it, but directly over win-tab-b.
    const consumed = dropTabOutsideWindow(
      makePointerEvent({ clientX: 1924, clientY: 300, screenX: 1924, screenY: 300 }),
      makeTabDragData()
    )
    expect(consumed).not.toBe(false)
    await flushMicrotasks()

    expect(dropTarget).toHaveBeenCalledWith(1924, 300)
    expect(callRuntimeRpc).toHaveBeenCalledWith({ kind: 'local' }, 'window.moveTabs', {
      hostId: LOCAL_EXECUTION_HOST_ID,
      workspaceKey: WORKSPACE_A,
      tabIds: [TAB_A],
      target: { windowKey: 'win-tab-b' }
    })
  })

  it('does not open a duplicate window when dragging the sole tab of a tab window onto an unrelated window', async () => {
    useAppStore.setState({
      groupsByWorktree: {
        [WORKSPACE_A]: [makeGroup([TAB_A])]
      },
      unifiedTabsByWorktree: {
        [WORKSPACE_A]: [makeTab(TAB_A, 'term-1', 0)]
      }
    })
    const snapshot: WindowOwnershipSnapshot = {
      claims: [
        {
          windowKey: 'win-tab-a',
          claims: [
            {
              kind: 'group',
              hostId: LOCAL_EXECUTION_HOST_ID,
              workspaceKey: WORKSPACE_A,
              groupId: GROUP_A
            }
          ]
        },
        {
          windowKey: 'win-b',
          claims: [
            { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WORKSPACE_B }
          ]
        }
      ],
      ownerByWorkspace: {
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, WORKSPACE_B)]: 'win-b'
      }
    }
    setWindowOwnershipSnapshot(snapshot, { hydrated: true })
    installWindowApi({
      dropTarget: vi.fn(async () => 'win-b'),
      windowKey: 'win-tab-a',
      windowKind: 'tab'
    })

    const consumed = dropTabOutsideWindow(
      makePointerEvent({ clientX: 2500, clientY: 400, screenX: 2500, screenY: 400 }),
      makeTabDragData()
    )
    expect(consumed).not.toBe(false)
    await flushMicrotasks()

    expect(callRuntimeRpc).not.toHaveBeenCalled()
  })

  it('moves nothing when the tab was closed while it was dragged', async () => {
    useAppStore.setState({
      unifiedTabsByWorktree: { [WORKSPACE_A]: [makeTab('tab-2', 'term-2', 1)] }
    })
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: true })
    installWindowApi({ dropTarget: async () => null })

    const data = makeTabDragData()
    expect(tabDropHighlightSource(data).build()?.items).toEqual([])
    dropTabOutsideWindow(
      makePointerEvent({ clientX: 2500, clientY: 400, screenX: 2500, screenY: 400 }),
      data
    )
    await flushMicrotasks()
    expect(callRuntimeRpc).not.toHaveBeenCalled()
  })

  it('floats a tab that reaches the window edge before the pointer does', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a drag that stays inside uses only these
    window.api = {
      ownership: {
        dropTarget: vi.fn(),
        updateDropHighlight: vi.fn(),
        floatingRow: { send: vi.fn(), onEvent: () => () => {} }
      }
    } as unknown as typeof window.api
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const box = document.createElement('div')
    Object.assign(box.style, { left: '500px', top: '5px', width: '130px', height: '26px' })
    const node = box.appendChild(document.createElement('div'))
    const { result } = renderHook(() => useTabWindowDrag())
    result.current.setTabPreviewNode(node)
    const opened = (clientX: number, clientY = 18) => {
      result.current.followTab(
        makePointerEvent({ clientX, clientY, screenX: clientX, screenY: clientY }),
        makeTabDragData(),
        { x: 540, y: 18 }
      )
      return open.mock.calls.length
    }
    // The window is 1920 wide and the tab reaches 90 px right of the pointer.
    expect([opened(700), opened(300), opened(1850)]).toEqual([0, 0, 1])
    expect(result.current.isTabOutsideRef.current).toBe(false)
  })
})
