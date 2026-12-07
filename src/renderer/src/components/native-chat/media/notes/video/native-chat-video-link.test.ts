// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const owner = vi.hoisted((): { host: string | null } => ({ host: 'local' }))
vi.mock('@/lib/workspace/ownership/worktree-runtime-owner', () => ({
  getKnownExecutionHostIdForWorktree: () => owner.host
}))
const toastMessage = vi.hoisted(() => vi.fn())
vi.mock('sonner', () => ({ toast: { message: toastMessage } }))

import { nativeChatVideoLinkRoute, openNativeChatVideoLink } from './native-chat-video-link'
import {
  closeNativeChatVideoNotes,
  useNativeChatVideoNotesRequest
} from './native-chat-video-notes-request'
import { act, renderHook } from '@testing-library/react'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the route reads no state itself; ownership is mocked.
const STATE = {} as Parameters<typeof nativeChatVideoLinkRoute>[0]
const link = (path: string, runtimeEnvironmentId: string | null = null) => ({
  absolutePath: path,
  worktreeId: 'repo::/work',
  runtimeEnvironmentId
})

beforeEach(() => {
  owner.host = 'local'
  toastMessage.mockClear()
})
afterEach(() => document.body.replaceChildren())

it('opens notes only for a video whose workspace is known to be on this computer', () => {
  expect(nativeChatVideoLinkRoute(STATE, link('/work/demo.mp4'), false)).toBe('notes')
  expect(nativeChatVideoLinkRoute(STATE, link('/work/demo.webm'), false)).toBe('notes')
  // Not a video: the link opens as it always did.
  expect(nativeChatVideoLinkRoute(STATE, link('/work/notes.md'), false)).toBeNull()
  // A paired server, the web client, an SSH host, or an owner not yet known keep the editor route.
  expect(nativeChatVideoLinkRoute(STATE, link('/work/demo.mp4', 'env-1'), false)).toBe('not-local')
  expect(nativeChatVideoLinkRoute(STATE, link('/work/demo.mp4'), true)).toBe('not-local')
  owner.host = 'ssh:box'
  expect(nativeChatVideoLinkRoute(STATE, link('/work/demo.mp4'), false)).toBe('not-local')
  owner.host = null
  expect(nativeChatVideoLinkRoute(STATE, link('/work/demo.mp4'), false)).toBe('not-local')
})

it('a video that is not local opens in the editor, and says once why notes are not offered', () => {
  const openInEditor = vi.fn()
  const anchor = document.createElement('a')
  for (let i = 0; i < 2; i += 1) {
    expect(
      openNativeChatVideoLink({
        route: 'not-local',
        absolutePath: '/work/demo.mp4',
        anchor,
        openInEditor
      })
    ).toBe(true)
  }
  expect(openInEditor).toHaveBeenCalledTimes(2)
  expect(toastMessage).toHaveBeenCalledTimes(1)
})

it('the viewer stays with its chat after the link row that opened it is gone', () => {
  const root = document.createElement('div')
  root.dataset.nativeChatRoot = 'true'
  const row = document.createElement('div')
  const anchor = document.createElement('a')
  row.append(anchor)
  root.append(row)
  document.body.append(root)
  const other = document.createElement('div')
  document.body.append(other)

  const mine = renderHook(() => useNativeChatVideoNotesRequest({ current: root }))
  const theirs = renderHook(() => useNativeChatVideoNotesRequest({ current: other }))
  act(() => {
    openNativeChatVideoLink({
      route: 'notes',
      absolutePath: '/work/demo.mp4',
      anchor,
      openInEditor: () => {}
    })
  })
  expect(mine.result.current?.title).toBe('demo.mp4')
  expect(theirs.result.current).toBeNull()
  // The transcript replaces the row (virtualized away, or new output): the viewer is still open.
  act(() => row.remove())
  mine.rerender()
  expect(mine.result.current?.path).toBe('/work/demo.mp4')
  act(() => closeNativeChatVideoNotes(mine.result.current!))
  expect(mine.result.current).toBeNull()
})
