import { act } from 'react'
import { create, type ReactTestRenderer } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import { useMobileFileExplorerShare } from './use-mobile-file-explorer-share'

const sharer = vi.hoisted(() => ({ share: vi.fn(), cancel: vi.fn() }))
vi.mock('../../platform/file-sharing/file-sharer', () => ({ useFileSharer: () => sharer }))
vi.mock('../../platform/haptics/haptics', () => ({ triggerError: () => {} }))

it('keeps a cancelled share reply from settling a newer attempt for the same file', async () => {
  const cancelled = Promise.withResolvers<void>()
  const failed = Promise.withResolvers<void>()
  const retried = Promise.withResolvers<void>()
  sharer.share
    .mockReturnValueOnce(cancelled.promise)
    .mockReturnValueOnce(failed.promise)
    .mockReturnValueOnce(retried.promise)
  const file = { name: 'build.apk', relativePath: 'dist/build.apk' }
  let latest: ReturnType<typeof useMobileFileExplorerShare> = null
  function PreviewShare() {
    latest = useMobileFileExplorerShare('dist/build.apk', 'workspace-1')
    return null
  }
  const read = () => latest!
  let renderer!: ReactTestRenderer
  await act(() => {
    renderer = create(<PreviewShare />)
  })
  try {
    await act(async () => {
      read().share(file)
    })
    expect(read().sharing).toBe('dist/build.apk')

    await act(async () => {
      read().cancel()
    })
    expect(read().sharing).toBeNull()
    expect(read().failure).toBeNull()
    expect(sharer.cancel).toHaveBeenCalledTimes(1)

    await act(async () => {
      read().share(file)
    })
    await act(async () => {
      cancelled.reject(new Error('Aborted transfer'))
      await Promise.resolve()
    })
    expect(read().sharing).toBe('dist/build.apk')
    expect(read().failure).toBeNull()

    await act(async () => {
      failed.reject(new Error('Presenter failed'))
      await Promise.resolve()
    })
    expect(read().sharing).toBeNull()
    expect(read().failure).toMatchObject({ retryable: true })

    await act(async () => {
      read().share(file)
    })
    expect(read().failure).toBeNull()
    expect(read().sharing).toBe('dist/build.apk')
    await act(async () => {
      retried.resolve()
      await Promise.resolve()
    })
    expect(read().sharing).toBeNull()
    expect(read().failure).toBeNull()
  } finally {
    await act(() => renderer.unmount())
  }
})
