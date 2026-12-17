// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import {
  SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT,
  type ScrollToCurrentWorkspaceRevealRequestDetail
} from '@/lib/workspace/navigation/scroll-to-current-workspace-status'
import type { SidebarRevealTarget } from '../../../../../../shared/sidebar-list/sidebar-reveal-target'
import {
  isProjectsListRevealRequest,
  useHeldWorkspaceRevealRequest
} from './use-workspace-reveal-body-redirect'

afterEach(cleanup)

it('replays only Projects-owned reveal requests, so Bots never receives one twice', () => {
  let section: SidebarRevealTarget['section'] = 'bots'
  const { rerender } = renderHook(
    ({ holding }) =>
      useHeldWorkspaceRevealRequest(holding, undefined, (detail) =>
        isProjectsListRevealRequest(detail, () => section)
      ),
    { initialProps: { holding: true } }
  )
  const replayed: unknown[] = []
  const onReplay = (event: Event): void => {
    replayed.push(event instanceof CustomEvent ? event.detail : event)
  }
  // Each request arrives while the list loads; whatever the hold replays on release is recorded.
  const holdThenRelease = (detail: ScrollToCurrentWorkspaceRevealRequestDetail): unknown[] => {
    rerender({ holding: true })
    window.dispatchEvent(
      new CustomEvent(SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT, { detail })
    )
    replayed.length = 0
    window.addEventListener(SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT, onReplay)
    rerender({ holding: false })
    window.removeEventListener(SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT, onReplay)
    return [...replayed]
  }

  const rename = { target: { type: 'active-workspace' }, beginRename: true } as const
  expect(holdThenRelease(rename)).toEqual([])
  const row = { target: { type: 'sidebar-row', rowKey: 'row-1' } } as const
  expect(holdThenRelease(row)).toEqual([row])
  section = 'projects'
  expect(holdThenRelease(rename)).toEqual([rename])
  section = 'none'
  expect(holdThenRelease(rename)).toEqual([])
})
