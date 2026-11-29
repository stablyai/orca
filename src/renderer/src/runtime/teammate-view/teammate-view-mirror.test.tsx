// @vitest-environment happy-dom

import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import {
  buildWorkspaceSessionPayload,
  SESSION_RELEVANT_FIELDS
} from '@/lib/workspace/persistence/workspace-session'
import { buildWorkspaceSessionPatch } from '@/lib/workspace/persistence/workspace-session-patch'
import { personWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import { useTeammateViewMirror } from './teammate-view-mirror'

const HOME = 'folder:home-1'
const VIEW = personWorkspaceKey({
  folderWorkspaceId: 'home-1',
  botId: 'bot-1',
  accountId: 'acct-p'
})
const PTY = `${VIEW}@@serve-1`

// A teammate's frame as the host serves it to a watched read (trimmed from a real one).
const frame = {
  worktree: HOME,
  publicationEpoch: 'renderer:epoch-1',
  snapshotVersion: 3,
  activeGroupId: 'g-1',
  activeTabId: 'tab-1::leaf-1',
  activeTabType: 'terminal',
  tabGroups: [{ id: 'g-1', activeTabId: 'tab-1', tabOrder: ['tab-1', 'page-1'] }],
  tabs: [
    {
      type: 'terminal',
      id: 'tab-1::leaf-1',
      parentTabId: 'tab-1',
      leafId: 'leaf-1',
      title: 'Terminal 1',
      customTitle: null,
      ptyId: PTY,
      parentLayout: {
        root: { type: 'leaf', leafId: 'leaf-1' },
        activeLeafId: 'leaf-1',
        expandedLeafId: null,
        ptyIdsByLeafId: { 'leaf-1': PTY }
      },
      isActive: true,
      status: 'ready',
      terminal: 'term_handle-1'
    },
    {
      type: 'browser',
      id: 'page-1',
      title: 'Browser',
      browserWorkspaceId: 'page-1',
      browserPageId: 'page-1',
      browserProfileId: 'default',
      placement: {
        kind: 'client',
        browserHostClientId: 'client-1',
        browserHostGeneration: 1,
        pageHostGeneration: 1
      },
      url: 'https://example.com/',
      faviconUrl: null,
      loading: false,
      canGoBack: false,
      canGoForward: false,
      isActive: false,
      clientHost: { deviceName: 'Laptop', offline: false }
    }
  ]
}

function ownerWithATab(): void {
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState({ activeWorktreeId: HOME })
  useAppStore.getState().createTab(HOME)
}

/** Every top-level record that still names the view's key. */
function recordsNaming(key: string): string[] {
  return Object.entries(useAppStore.getState()).flatMap(([field, value]) =>
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.hasOwn(value, key)
      ? [field]
      : []
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('viewing a teammate workspace', () => {
  it('leaves the session this window saves unchanged while open and after leaving', async () => {
    ownerWithATab()
    let push: ((response: unknown) => void) | null = null
    const unsubscribe = vi.fn()
    vi.stubGlobal('api', {
      ...window.api,
      runtime: {
        ...window.api?.runtime,
        subscribe: vi.fn(async (_request: unknown, onResponse: (response: unknown) => void) => {
          push = onResponse
          return { unsubscribe }
        })
      }
    })
    const before = buildWorkspaceSessionPayload(useAppStore.getState())
    const beforePatch = buildWorkspaceSessionPatch(useAppStore.getState(), SESSION_RELEVANT_FIELDS)

    const { unmount } = renderHook(() => useTeammateViewMirror())
    act(() => useAppStore.getState().setTeammateView(HOME, VIEW))
    await vi.waitFor(() => expect(push).not.toBeNull())
    act(() => push?.({ ok: true, result: { type: 'snapshot', ...frame } }))

    // Precondition: the view really drew into this window's store.
    expect(useAppStore.getState().tabsByWorktree[VIEW]?.map((tab) => tab.ptyId)).toEqual([PTY])
    expect(buildWorkspaceSessionPayload(useAppStore.getState())).toEqual(before)
    expect(buildWorkspaceSessionPatch(useAppStore.getState(), SESSION_RELEVANT_FIELDS)).toEqual(
      beforePatch
    )

    act(() => useAppStore.getState().setTeammateView(HOME, null))
    expect(unsubscribe).toHaveBeenCalledOnce()
    expect(recordsNaming(VIEW)).toEqual([])
    expect(buildWorkspaceSessionPayload(useAppStore.getState())).toEqual(before)
    unmount()
  })
})
