// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import {
  requestScrollToCurrentWorkspaceReveal,
  requestScrollToCurrentWorkspaceRevealAndRename,
  SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT
} from '@/lib/workspace/navigation/scroll-to-current-workspace-status'
import {
  BOTS_GROUP_KEY,
  PROJECTS_SECTION_GROUP_KEY
} from '../../../../../../shared/sidebar-list/sections/group-keys'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import type { SidebarRevealTarget } from '../../../../../../shared/sidebar-list/sidebar-reveal-target'
import { useHeldWorkspaceRevealRequest } from './use-workspace-reveal-body-redirect'

afterEach(cleanup)

const project = { section: 'projects', worktreeId: 'same', executionHostId: 'local' } as const

function holdRequest(request: () => void, initial: SidebarRevealTarget = project) {
  let target = initial
  const { result } = renderHook(() => useHeldWorkspaceRevealRequest('projects', () => target))
  request()
  return {
    select(next: SidebarRevealTarget) {
      target = next
    },
    release() {
      const replayed: unknown[] = []
      const record = (event: Event): void => {
        replayed.push(event instanceof CustomEvent ? event.detail : event)
      }
      window.addEventListener(SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT, record)
      result.current()
      window.removeEventListener(SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT, record)
      return replayed
    }
  }
}

it('releases a rename once, only to the original host-qualified workspace', () => {
  const current = holdRequest(requestScrollToCurrentWorkspaceRevealAndRename)
  expect(current.release()).toEqual([{ target: { type: 'active-workspace' }, beginRename: true }])
  expect(current.release()).toEqual([])

  const moved = holdRequest(requestScrollToCurrentWorkspaceRevealAndRename)
  moved.select({ ...project, executionHostId: 'ssh:remote' })
  expect(moved.release()).toEqual([])
})

it('a newer Bots reveal supersedes a held rename even if the original project is active again', () => {
  const bot = { section: 'bots', entryKey: 'local/bot', hostDown: false } as const
  expect(holdRequest(requestScrollToCurrentWorkspaceRevealAndRename, bot).release()).toEqual([])
  const held = holdRequest(requestScrollToCurrentWorkspaceRevealAndRename)
  held.select(bot)
  requestScrollToCurrentWorkspaceReveal()
  held.select(project)
  expect(held.release()).toEqual([])
})

it('drops a held rename on intervening input', () => {
  const held = holdRequest(requestScrollToCurrentWorkspaceRevealAndRename)
  document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
  expect(held.release()).toEqual([])
})

it('a directly requested rename supersedes the hold even if it completes before mount', () => {
  const held = holdRequest(requestScrollToCurrentWorkspaceRevealAndRename)
  appStoreActions.setRenamingWorktreeId('another')
  appStoreActions.setRenamingWorktreeId(null)
  expect(held.release()).toEqual([])
})

it('only a newer row request can supersede a held rename when Bots folds', () => {
  const { collapsedGroups } = useAppStore.getState()
  const navigate = () => appStoreActions.revealWorktreeInSidebar('same', { rowKey: 'row' })
  try {
    const held = holdRequest(() => {
      navigate()
      requestScrollToCurrentWorkspaceRevealAndRename()
    })
    useAppStore.setState({ collapsedGroups: new Set([...collapsedGroups, BOTS_GROUP_KEY]) })
    expect(held.release()).toEqual([{ target: { type: 'active-workspace' }, beginRename: true }])

    const next = holdRequest(requestScrollToCurrentWorkspaceRevealAndRename)
    navigate()
    expect(next.release()).toEqual([])
  } finally {
    appStoreActions.clearPendingRevealWorktreeId()
    useAppStore.setState({ collapsedGroups })
  }
})

it.each([
  [PROJECTS_SECTION_GROUP_KEY, project],
  ['project:repo:repo-1', project],
  ['pinned', project],
  ['pinned:host:ssh:gpu-vm', { ...project, executionHostId: 'ssh:gpu-vm' }]
] as const)('folding %s supersedes only earlier Projects reveals', (key, target) => {
  const first = holdRequest(requestScrollToCurrentWorkspaceReveal, target)
  const { collapsedGroups } = useAppStore.getState()
  useAppStore.setState({ collapsedGroups: new Set([...collapsedGroups, key]) })
  try {
    expect(first.release()).toEqual([])
    const next = holdRequest(requestScrollToCurrentWorkspaceReveal, target)
    expect(next.release()).toHaveLength(1)
  } finally {
    useAppStore.setState({ collapsedGroups })
  }
})

it('holds a reveal request fired while the sidebar is closed and replays it after mount', () => {
  const { result } = renderHook(() => useHeldWorkspaceRevealRequest('closed', () => project))
  requestScrollToCurrentWorkspaceReveal()
  const replayed: unknown[] = []
  const record = (event: Event): void => {
    replayed.push(event instanceof CustomEvent ? event.detail : event)
  }
  window.addEventListener(SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT, record)
  try {
    result.current()
  } finally {
    window.removeEventListener(SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT, record)
  }
  expect(replayed).toEqual([null])
})
