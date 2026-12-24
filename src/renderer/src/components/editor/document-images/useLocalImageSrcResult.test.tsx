// @vitest-environment happy-dom

import { Activity } from 'react'
import { act, cleanup, render, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { readLocalImagePreview } from './local-image-src-reader'
import {
  blobUrlCache,
  invalidateLocalImageCache,
  resetLocalImageCacheState
} from './local-image-src-cache'
import { useLocalImageSrcResult } from './useLocalImageSrc'
import { localImagePathToSrc } from './local-image-src-path'
import { resolveImageAbsolutePath } from '../markdown/link-routing/markdown-preview-links'

vi.mock('./local-image-src-reader', () => ({ readLocalImagePreview: vi.fn() }))
vi.mock('@/diagnostics/crash-reporting/crash-breadcrumb-recorder', () => ({
  recordRendererCrashBreadcrumb: vi.fn()
}))

type Read = Awaited<ReturnType<typeof readLocalImagePreview>>

afterEach(() => {
  cleanup()
  resetLocalImageCacheState()
  vi.clearAllMocks()
})

/** Reads that fail when told to; the loader turns a failed read into no image. */
function pendingReads(): ((error: Error) => void)[] {
  const fails: ((error: Error) => void)[] = []
  vi.mocked(readLocalImagePreview).mockImplementation(
    () => new Promise<Read>((_, reject) => fails.push(reject))
  )
  return fails
}

it('is loading until its first read settles, then failed when nothing was read', async () => {
  const finishes = pendingReads()
  const { result } = renderHook(() => useLocalImageSrcResult('/tmp/shot.png', '/tmp/shot.png'))
  expect(result.current.status).toBe('loading')

  await act(async () => finishes[0](new Error('unreadable')))
  expect(result.current.status).toBe('failed')
})

it('settles both readers when a shared retry fails, with or without a cached image', async () => {
  const failures = pendingReads()
  vi.mocked(readLocalImagePreview).mockResolvedValueOnce({ content: 'AAAA', isBinary: true })
  const useImage = () => useLocalImageSrcResult('/tmp/shared.png', '/tmp/shared.png')
  const first = renderHook(useImage)
  const second = renderHook(useImage)
  const statuses = () => [first.result.current.status, second.result.current.status]
  await act(async () => {})
  expect(statuses()).toEqual(['ready', 'ready'])

  for (const reader of [first, second]) {
    act(() => reader.result.current.retry())
    expect(statuses()).toEqual(['loading', 'loading'])
    await act(async () => failures.shift()!(new Error('unreadable')))
    expect(statuses()).toEqual(['failed', 'failed'])
  }
})

it('stays loading when an invalidation supersedes the read in flight', async () => {
  const finishes = pendingReads()
  const { result } = renderHook(() => useLocalImageSrcResult('/tmp/shot.png', '/tmp/shot.png'))
  act(() => invalidateLocalImageCache())

  await act(async () => finishes[0](new Error('unreadable')))
  expect(result.current.status).toBe('loading')
})

it('fails at once when there is nothing to read', () => {
  const { result } = renderHook(() => useLocalImageSrcResult(undefined, ''))
  expect(result.current.status).toBe('failed')
})

/** `a.png` reads at once the first time; every later read waits until the test lets it finish. */
function readsWithPendingRepeat(): void {
  let firstA = true
  vi.mocked(readLocalImagePreview).mockImplementation((path) => {
    if (path.endsWith('a.png') && firstA) {
      firstA = false
      return Promise.resolve({ content: 'AAAA', isBinary: true, mimeType: 'image/png' })
    }
    return new Promise<Read>(() => {})
  })
}

function evict(url: string | undefined): void {
  for (const [key, cached] of blobUrlCache) {
    if (cached === url) {
      blobUrlCache.delete(key)
    }
  }
}

it('is loading, not ready, on returning to an image the cache evicted meanwhile', async () => {
  readsWithPendingRepeat()
  const { result, rerender } = renderHook(({ path }) => useLocalImageSrcResult(path, path), {
    initialProps: { path: '/tmp/a.png' }
  })
  await act(async () => {})
  const shown = result.current.src
  expect(result.current.status).toBe('ready')

  rerender({ path: '/tmp/b.png' })
  evict(shown)
  rerender({ path: '/tmp/a.png' })
  expect(result.current.status).toBe('loading')
})

it('is ready at once on returning to an image the cache still holds', async () => {
  readsWithPendingRepeat()
  const { result, rerender } = renderHook(({ path }) => useLocalImageSrcResult(path, path), {
    initialProps: { path: '/tmp/a.png' }
  })
  await act(async () => {})
  const shown = result.current.src

  rerender({ path: '/tmp/b.png' })
  rerender({ path: '/tmp/a.png' })
  expect(result.current.status).toBe('ready')
  expect(result.current.src).toBe(shown)
})

it('reads again when shown after the window refocused while its pane was hidden', async () => {
  vi.mocked(readLocalImagePreview).mockResolvedValue({
    content: 'AAAA',
    isBinary: true,
    mimeType: 'image/png'
  })
  let latest: ReturnType<typeof useLocalImageSrcResult> | undefined
  function Image(): null {
    latest = useLocalImageSrcResult('/tmp/a.png', '/tmp/a.png')
    return null
  }
  const pane = (visible: boolean) => (
    <Activity mode={visible ? 'visible' : 'hidden'}>
      <Image />
    </Activity>
  )
  const { rerender } = render(pane(true))
  await act(async () => {})
  const first = latest?.src
  expect(latest?.status).toBe('ready')

  rerender(pane(false))
  act(() => invalidateLocalImageCache())
  rerender(pane(true))
  await act(async () => {})
  expect(latest?.status).toBe('ready')
  expect(latest?.src).toBeDefined()
  expect(latest?.src).not.toBe(first)
})

it('never returns a revoked blob URL when shown again after the 30s invalidation grace window', async () => {
  vi.useFakeTimers()
  try {
    let resolveReread: ((value: Read) => void) | undefined
    vi.mocked(readLocalImagePreview)
      .mockResolvedValueOnce({ content: 'AAAA', isBinary: true, mimeType: 'image/png' })
      .mockImplementationOnce(
        () =>
          new Promise<Read>((resolve) => {
            resolveReread = resolve
          })
      )
    const snapshots: ReturnType<typeof useLocalImageSrcResult>[] = []
    function Image(): null {
      const result = useLocalImageSrcResult('/tmp/a.png', '/tmp/a.png')
      snapshots.push(result)
      return null
    }
    const pane = (visible: boolean) => (
      <Activity mode={visible ? 'visible' : 'hidden'}>
        <Image />
      </Activity>
    )
    const { rerender } = render(pane(true))
    await act(async () => {})
    const first = snapshots.at(-1)?.src
    expect(first).toMatch(/^blob:/)

    rerender(pane(false))
    act(() => invalidateLocalImageCache())
    act(() => {
      vi.advanceTimersByTime(30_000)
    })

    snapshots.length = 0
    rerender(pane(true))
    expect(snapshots.some((snap) => snap.src === first)).toBe(false)
    expect(snapshots.at(-1)?.status).toBe('loading')

    await act(async () => {
      resolveReread?.({ content: 'BBBB', isBinary: true, mimeType: 'image/png' })
    })
    expect(snapshots.at(-1)?.status).toBe('ready')
    expect(snapshots.at(-1)?.src).toMatch(/^blob:/)
    expect(snapshots.at(-1)?.src).not.toBe(first)
  } finally {
    vi.useRealTimers()
  }
})

it('updates a previously failed consumer when another consumer caches the same file and drops expired grace URLs', async () => {
  vi.useFakeTimers()
  try {
    vi.mocked(readLocalImagePreview)
      .mockRejectedValueOnce(new Error('missing'))
      .mockResolvedValueOnce({ content: 'AAAA', isBinary: true, mimeType: 'image/png' })
      .mockImplementationOnce(() => new Promise<Read>(() => {}))

    const first = renderHook(() => useLocalImageSrcResult('/tmp/late.png', '/tmp/late.png'))
    await act(async () => {})
    expect(first.result.current.status).toBe('failed')

    const second = renderHook(() => useLocalImageSrcResult('/tmp/late.png', '/tmp/late.png'))
    await act(async () => {})
    const cachedUrl = second.result.current.src
    expect(cachedUrl).toMatch(/^blob:/)
    expect(first.result.current.status).toBe('ready')
    expect(first.result.current.src).toBe(cachedUrl)

    act(() => invalidateLocalImageCache())
    expect(first.result.current.src).toBe(cachedUrl)
    expect(first.result.current.status).toBe('loading')
    expect(second.result.current.src).toBe(cachedUrl)
    expect(second.result.current.status).toBe('loading')

    act(() => {
      vi.advanceTimersByTime(30_000)
    })
    expect(first.result.current.src).toBeUndefined()
    expect(second.result.current.src).toBeUndefined()
  } finally {
    vi.useRealTimers()
  }
})

it('preserves #, ?, and % in absolute paths while keeping relative refs, URLs, tokens, and surrogates safe', () => {
  const specialPosix = '/tmp/Screenshot #1 (50%)?.png'
  expect(resolveImageAbsolutePath(localImagePathToSrc(specialPosix), specialPosix)).toBe(
    specialPosix
  )
  const specialWindows = 'C:\\Users\\me\\Screenshot #1 (50%)?.png'
  expect(resolveImageAbsolutePath(localImagePathToSrc(specialWindows), specialWindows)).toBe(
    'C:/Users/me/Screenshot #1 (50%)?.png'
  )
  expect(resolveImageAbsolutePath(localImagePathToSrc('shot.png'), '/project/shot.png')).toBe(
    '/project/shot.png'
  )
  expect(localImagePathToSrc('https://example.invalid/a#b?c=1')).toBe(
    'https://example.invalid/a#b?c=1'
  )
  expect(localImagePathToSrc('file:///tmp/already%20%231.png')).toBe(
    'file:///tmp/already%20%231.png'
  )
  expect(localImagePathToSrc('orca-browser-file:abc/shot.png')).toBe(
    'orca-browser-file:abc/shot.png'
  )
  expect(() => localImagePathToSrc('/tmp/bad-\uD800.png')).not.toThrow()
  expect(
    resolveImageAbsolutePath(localImagePathToSrc('/tmp/bad-\uD800.png'), '/tmp/bad-\uD800.png')
  ).toBe(null)
})
