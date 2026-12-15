// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('../NativeChatMediaViewer', () => ({
  NativeChatMediaViewer: ({ title, src }: { title: string; src: string | null }) => (
    <div data-viewer data-src={src ?? ''}>
      {title}
    </div>
  )
}))

import { NativeChatVideoNotesHost } from './NativeChatVideoNotesHost'
import { openNativeChatVideoNotes } from './native-chat-video-notes-request'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

function chatWithHost(fs: { readFile: () => Promise<unknown>; stat: () => Promise<unknown> }) {
  vi.stubGlobal('api', { fs })
  const root = document.createElement('div')
  root.dataset.nativeChatRoot = 'true'
  document.body.append(root)
  const anchor = document.createElement('a')
  root.append(anchor)
  const mount = document.createElement('div')
  root.append(mount)
  const view = render(<NativeChatVideoNotesHost root={{ current: root }} />, { container: mount })
  return { root, anchor, view }
}

it('a folder named like a video opens as a folder, never showing the viewer first', async () => {
  const stat = Promise.withResolvers<{ size: number; isDirectory: boolean; mtime: number }>()
  // A range preview is minted from the name alone: the read answers with a URL for a folder too.
  const readFile = vi.fn(async () => ({ mediaUrl: 'orca-media://assets' }))
  const { root, anchor } = chatWithHost({ readFile, stat: () => stat.promise })
  const openInEditor = vi.fn()
  act(() => {
    openNativeChatVideoNotes({
      path: '/work/assets.mp4',
      title: 'assets.mp4',
      root,
      opener: anchor,
      openInEditor
    })
  })
  expect(root.querySelector('[data-viewer]')).toBeNull()
  await act(async () => {
    stat.resolve({ size: 0, isDirectory: true, mtime: 0 })
    await stat.promise
  })
  await vi.waitFor(() => expect(openInEditor).toHaveBeenCalledTimes(1))
  expect(root.querySelector('[data-viewer]')).toBeNull()
  expect(readFile).not.toHaveBeenCalled()
})

it('a video that can’t be read stays in the viewer, which says so', async () => {
  const { root, anchor } = chatWithHost({
    readFile: () => Promise.reject(new Error('ENOENT')),
    stat: () => Promise.reject(new Error('ENOENT'))
  })
  const openInEditor = vi.fn()
  act(() => {
    openNativeChatVideoNotes({
      path: '/work/gone.mp4',
      title: 'gone.mp4',
      root,
      opener: anchor,
      openInEditor
    })
  })
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
  expect(openInEditor).not.toHaveBeenCalled()
  expect(root.querySelector('[data-viewer]')?.textContent).toBe('gone.mp4')
})

it('a video opens in the viewer, loading, once it is known not to be a folder', async () => {
  const stat = Promise.withResolvers<{ size: number; isDirectory: boolean; mtime: number }>()
  const read = Promise.withResolvers<unknown>()
  const { root, anchor } = chatWithHost({ readFile: () => read.promise, stat: () => stat.promise })
  act(() => {
    openNativeChatVideoNotes({
      path: '/work/demo.mp4',
      title: 'demo.mp4',
      root,
      opener: anchor,
      openInEditor: vi.fn()
    })
  })
  expect(root.querySelector('[data-viewer]')).toBeNull()
  await act(async () => {
    stat.resolve({ size: 1024, isDirectory: false, mtime: 0 })
    await stat.promise
  })
  // A slow read still shows the viewer (its loading line, and Esc), with no source yet.
  await vi.waitFor(() =>
    expect(root.querySelector('[data-viewer]')?.getAttribute('data-src')).toBe('')
  )
  await act(async () => {
    read.resolve({ mediaUrl: 'orca-media://demo' })
    await read.promise
  })
  await vi.waitFor(() =>
    expect(root.querySelector('[data-viewer]')?.getAttribute('data-src')).toBe('orca-media://demo')
  )
})
