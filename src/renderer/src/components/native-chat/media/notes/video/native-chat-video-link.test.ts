// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const owner = vi.hoisted((): { host: string | null } => ({ host: 'local' }))
vi.mock('@/lib/workspace/ownership/worktree-runtime-owner', () => ({
  getKnownExecutionHostIdForWorktree: () => owner.host
}))

import {
  nativeChatLinkRoot,
  nativeChatVideoLinkRoute,
  openNativeChatVideoLink
} from './native-chat-video-link'
import {
  closeNativeChatVideoNotes,
  holdNativeChatVideoNotesHost,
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
})
afterEach(() => document.body.replaceChildren())

it('opens notes only for a video whose workspace is known to be on this computer', () => {
  expect(nativeChatVideoLinkRoute(STATE, link('/work/demo.mp4'), false)).toBe('notes')
  expect(nativeChatVideoLinkRoute(STATE, link('/work/demo.webm'), false)).toBe('notes')
  // Not a video: the link opens as it always did.
  expect(nativeChatVideoLinkRoute(STATE, link('/work/notes.md'), false)).toBeNull()
  // A paired server, the web client, an SSH host, or an owner not yet known keep the editor route.
  expect(nativeChatVideoLinkRoute(STATE, link('/work/demo.mp4', 'env-1'), false)).toBe('not-local')
  expect(nativeChatVideoLinkRoute(STATE, link('/work/demo.mp4'), true)).toBe('web')
  owner.host = 'ssh:box'
  expect(nativeChatVideoLinkRoute(STATE, link('/work/demo.mp4'), false)).toBe('not-local')
  owner.host = null
  expect(nativeChatVideoLinkRoute(STATE, link('/work/demo.mp4'), false)).toBe('not-local')
})

it('an attached video opens as any attached file does, whatever the click', () => {
  const attached = '/data/agent-session-attachments/0a1b2c3d-0a1b-0a1b-0a1b-0a1b2c3d4e5f/clip.mp4'
  expect(nativeChatVideoLinkRoute(STATE, link(attached), false)).toBe('attached')
  const openInEditor = vi.fn()
  const root = document.createElement('div')
  root.dataset.nativeChatRoot = 'true'
  const anchor = document.createElement('a')
  root.append(anchor)
  document.body.append(root)
  const notes = renderHook(() => useNativeChatVideoNotesRequest({ current: root }))
  act(() => {
    openNativeChatVideoLink({
      route: 'attached',
      absolutePath: attached,
      root,
      anchor,
      openInEditor
    })
  })
  expect(openInEditor).toHaveBeenCalledTimes(1)
  expect(notes.result.current).toBeNull()
})

it('the popover’s Open still opens notes after the link’s row left the transcript', () => {
  const root = document.createElement('div')
  root.dataset.nativeChatRoot = 'true'
  const row = document.createElement('div')
  const anchor = document.createElement('a')
  row.append(anchor)
  root.append(row)
  document.body.append(root)
  const notes = renderHook(() => useNativeChatVideoNotesRequest({ current: root }))
  // Found at the click; the row then scrolls away before Open is chosen in the popover.
  const clickedIn = nativeChatLinkRoot(anchor)
  row.remove()
  const openInEditor = vi.fn()
  act(() => {
    openNativeChatVideoLink({
      route: 'notes',
      absolutePath: '/work/demo.mp4',
      root: clickedIn,
      anchor,
      openInEditor
    })
  })
  expect(openInEditor).not.toHaveBeenCalled()
  expect(notes.result.current?.path).toBe('/work/demo.mp4')
  act(() => closeNativeChatVideoNotes(notes.result.current!))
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
      root: nativeChatLinkRoot(anchor),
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

it('a chat that goes drops its open video, but a host that remounts at once keeps it', async () => {
  const root = document.createElement('div')
  root.dataset.nativeChatRoot = 'true'
  const anchor = document.createElement('a')
  root.append(anchor)
  document.body.append(root)
  const mine = renderHook(() => useNativeChatVideoNotesRequest({ current: root }))
  const leave = holdNativeChatVideoNotesHost(root)
  act(() => {
    openNativeChatVideoLink({
      route: 'notes',
      absolutePath: '/work/demo.mp4',
      root: nativeChatLinkRoot(anchor),
      anchor,
      openInEditor: () => {}
    })
  })
  // Unmounted and mounted again in one go (a development double mount): still open.
  leave()
  const again = holdNativeChatVideoNotesHost(root)
  await act(async () => {
    await Promise.resolve()
  })
  expect(mine.result.current?.path).toBe('/work/demo.mp4')
  // The chat surface goes: its request goes with it, so coming back opens nothing stale.
  again()
  await act(async () => {
    await Promise.resolve()
  })
  expect(mine.result.current).toBeNull()
})
