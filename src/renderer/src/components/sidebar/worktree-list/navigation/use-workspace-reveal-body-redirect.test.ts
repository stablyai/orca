// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import {
  requestScrollToCurrentWorkspaceReveal,
  requestScrollToCurrentWorkspaceRevealAndRename,
  SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT
} from '@/lib/workspace/navigation/scroll-to-current-workspace-status'
import { appStoreActions } from '@/store/actions'
import type { SidebarRevealTarget } from '../../../../../../shared/sidebar-list/sidebar-reveal-target'
import { useHeldWorkspaceRevealRequest } from './use-workspace-reveal-body-redirect'

afterEach(cleanup)

const project = { section: 'projects', worktreeId: 'same', executionHostId: 'local' } as const

function holdRename(initial: SidebarRevealTarget = project) {
  let target = initial
  const { result } = renderHook(() => useHeldWorkspaceRevealRequest('projects', () => target))
  requestScrollToCurrentWorkspaceRevealAndRename()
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
  const current = holdRename()
  expect(current.release()).toEqual([{ target: { type: 'active-workspace' }, beginRename: true }])
  expect(current.release()).toEqual([])

  const moved = holdRename()
  moved.select({ ...project, executionHostId: 'ssh:remote' })
  expect(moved.release()).toEqual([])
})

it('a newer Bots reveal supersedes a held rename even if the original project is active again', () => {
  const bot = { section: 'bots', entryKey: 'local/bot', hostDown: false } as const
  expect(holdRename(bot).release()).toEqual([])
  const held = holdRename()
  held.select(bot)
  requestScrollToCurrentWorkspaceReveal()
  held.select(project)
  expect(held.release()).toEqual([])
})

it('drops a held rename on intervening input', () => {
  const held = holdRename()
  document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
  expect(held.release()).toEqual([])
})

it('a directly requested rename supersedes the hold even if it completes before mount', () => {
  const held = holdRename()
  appStoreActions.setRenamingWorktreeId('another')
  appStoreActions.setRenamingWorktreeId(null)
  expect(held.release()).toEqual([])
})
