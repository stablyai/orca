// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('../NativeChatMediaViewer', () => ({
  NativeChatMediaViewer: ({ title }: { title: string }) => <div data-viewer>{title}</div>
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

it('a folder named like a video opens as a folder, not in an unplayable viewer', async () => {
  const { root, anchor } = chatWithHost({
    readFile: () => Promise.reject(new Error('EISDIR')),
    stat: async () => ({ size: 0, isDirectory: true, mtime: 0 })
  })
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
  await vi.waitFor(() => expect(openInEditor).toHaveBeenCalledTimes(1))
  expect(root.querySelector('[data-viewer]')).toBeNull()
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

it('a folder named like a video never shows the viewer while its read is answered', async () => {
  const read = Promise.withResolvers<unknown>()
  const { root, anchor } = chatWithHost({
    readFile: () => read.promise,
    stat: async () => ({ size: 0, isDirectory: true, mtime: 0 })
  })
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
    read.reject(new Error('EISDIR'))
    await read.promise.catch(() => {})
  })
  await vi.waitFor(() => expect(openInEditor).toHaveBeenCalledTimes(1))
  expect(root.querySelector('[data-viewer]')).toBeNull()
})

it('a video opens in the viewer once its read has answered', async () => {
  const read = Promise.withResolvers<unknown>()
  const { root, anchor } = chatWithHost({
    readFile: () => read.promise,
    stat: () => Promise.reject(new Error('unused'))
  })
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
    read.resolve({ mediaUrl: 'orca-media://demo' })
    await read.promise
  })
  await vi.waitFor(() => expect(root.querySelector('[data-viewer]')?.textContent).toBe('demo.mp4'))
})
