// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const owner = vi.hoisted((): { host: string | null } => ({ host: 'local' }))
vi.mock('@/lib/workspace/ownership/worktree-runtime-owner', () => ({
  getKnownExecutionHostIdForWorktree: () => owner.host
}))
const toastMessage = vi.hoisted(() => vi.fn())
vi.mock('sonner', () => ({ toast: { message: toastMessage } }))

import {
  nativeChatVideoLinkRoute,
  nativeChatVideoNotesUnavailableText,
  openNativeChatVideoLink,
  resetNativeChatVideoNotesExplainedForTests,
  withVideoPrimary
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
  toastMessage.mockClear()
  resetNativeChatVideoNotesExplainedForTests()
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
  // Said once, in words about where the workspace is.
  expect(toastMessage.mock.calls).toEqual([
    [
      'Notes on video frames work for videos in workspaces on this computer, not on SSH hosts or paired servers.'
    ]
  ])
})

it('the link popover’s Open on a video that is not local says why, as a click does', () => {
  const openInEditor = vi.fn()
  const editorOpen = vi.fn()
  const anchor = document.createElement('a')
  const actions = withVideoPrimary(
    { primary: { label: 'Open', run: editorOpen } },
    'not-local',
    () =>
      openNativeChatVideoLink({
        route: 'not-local',
        absolutePath: '/work/demo.mp4',
        anchor,
        openInEditor
      })
  )
  actions.primary.run()
  expect(openInEditor).toHaveBeenCalledTimes(1)
  expect(editorOpen).not.toHaveBeenCalled()
  expect(toastMessage.mock.calls).toEqual([[nativeChatVideoNotesUnavailableText('not-local')]])
  // Not a video: the popover's Open is its own.
  const plain = { primary: { label: 'Open', run: editorOpen } }
  expect(withVideoPrimary(plain, null, () => false)).toBe(plain)
})

it('words each reason so it holds where it is read', () => {
  // The web client runs on another computer than the workspace: it never says "this computer".
  expect(nativeChatVideoNotesUnavailableText('web')).toBe(
    'Notes on video frames work in the desktop app.'
  )
  // Someone who attached the file isn't sent off to find a link to it.
  expect(nativeChatVideoNotesUnavailableText('attached')).toBe(
    'Notes on frames aren’t available for attached videos.'
  )
  expect(nativeChatVideoNotesUnavailableText('attached')).not.toMatch(/link/i)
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
