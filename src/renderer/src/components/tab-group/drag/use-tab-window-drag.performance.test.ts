// @vitest-environment happy-dom
// Perf contract (review of #76923): a tab drag that stays in its window does no window or store reads
// per move, and a release works out where the tab can go once.
import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf
} from '../../../../../shared/window-ownership/window-claims'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'
import type { TabDragItemData } from './tab-drag-data'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async () => ({ ok: true, windowKey: 'win-tabs' })
}))

import { useTabWindowDrag } from './use-tab-window-drag'

const WORKSPACE = 'repo-1::/tmp/ws-a'
const TAB: TabDragItemData = {
  kind: 'tab',
  worktreeId: WORKSPACE,
  groupId: 'group-a',
  unifiedTabId: 'tab-a',
  visibleTabId: 'tab-a',
  tabType: 'terminal',
  label: 'Terminal 1'
}
const at = (x: number): PointerEvent =>
  new PointerEvent('pointermove', { pointerType: 'mouse', clientX: x, clientY: 300 })

const originalStoreState = useAppStore.getState()

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', () => 1)
  useAppStore.setState({
    repos: [
      { id: 'repo-1', path: '/tmp/repo', displayName: 'repo', badgeColor: '#000000', addedAt: 1 }
    ],
    worktreesByRepo: {
      'repo-1': [
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: host resolution reads only these fields
        {
          id: WORKSPACE,
          repoId: 'repo-1',
          path: '/tmp/ws-a',
          hostId: LOCAL_EXECUTION_HOST_ID
        } as (typeof originalStoreState.worktreesByRepo)[string][number]
      ]
    },
    unifiedTabsByWorktree: {
      [WORKSPACE]: [
        {
          id: 'tab-a',
          entityId: 'term-1',
          groupId: 'group-a',
          worktreeId: WORKSPACE,
          contentType: 'terminal',
          label: 'tab-a',
          customLabel: null,
          color: null,
          sortOrder: 0,
          createdAt: 1
        }
      ]
    }
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  useAppStore.setState(originalStoreState, true)
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: true })
})

it.each([10, 100])('reads the window once and the store never over %i moves inside', (moves) => {
  const send = vi.fn()
  vi.stubGlobal('api', { ownership: { dropTarget: vi.fn(), updateDropHighlight: send } })
  const { result } = renderHook(() => useTabWindowDrag())
  let widthReads = 0
  vi.spyOn(window, 'innerWidth', 'get').mockImplementation(() => {
    widthReads += 1
    return 1000
  })
  const readStore = vi.spyOn(useAppStore, 'getState')
  for (let move = 0; move < moves; move += 1) {
    result.current.followTab(at(100 + move), TAB, { x: 100, y: 300 })
  }
  expect([widthReads, readStore.mock.calls.length, send.mock.calls.length]).toEqual([1, 0, 0])
})

it('lists the windows that can take the tab once per release', async () => {
  let listings = 0
  setWindowOwnershipSnapshot(
    {
      get claims() {
        listings += 1
        return []
      },
      ownerByWorkspace: { [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, WORKSPACE)]: 'win-own' }
    },
    { hydrated: true }
  )
  const dropTarget = vi.fn(async () => 'win-own')
  vi.stubGlobal('api', { ownership: { dropTarget, windowKey: MAIN_WINDOW_KEY } })
  const { result } = renderHook(() => useTabWindowDrag())
  listings = 0
  result.current.dropTab(at(5000), TAB)
  await vi.waitFor(() => expect(listings).toBeGreaterThan(0))
  expect(listings).toBe(1)
})
