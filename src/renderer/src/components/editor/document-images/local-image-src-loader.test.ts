import { afterEach, expect, it, vi } from 'vitest'
import { readLocalImagePreview } from './local-image-src-reader'
import { invalidateLocalImageCache, resetLocalImageCacheState } from './local-image-src-cache'
import { loadLocalImageAbsolutePath } from './useLocalImageSrc'

vi.mock('./local-image-src-reader', () => ({ readLocalImagePreview: vi.fn() }))
vi.mock('@/diagnostics/crash-reporting/crash-breadcrumb-recorder', () => ({
  recordRendererCrashBreadcrumb: vi.fn()
}))

afterEach(() => {
  resetLocalImageCacheState()
  vi.clearAllMocks()
  vi.restoreAllMocks()
})

it('abandons a read an invalidation supersedes mid-decode, and the reread succeeds', async () => {
  // Two slices of base64, so the decode yields once between them.
  const large = 'A'.repeat(4 * 1024 * 1024 + 4)
  vi.mocked(readLocalImagePreview)
    .mockResolvedValueOnce({ content: large, isBinary: true, mimeType: 'image/png' })
    .mockResolvedValueOnce({ content: 'AAAA', isBinary: true, mimeType: 'image/png' })
  const decode = globalThis.atob
  let invalidated = false
  vi.spyOn(globalThis, 'atob').mockImplementation((text) => {
    if (!invalidated) {
      invalidated = true
      invalidateLocalImageCache()
    }
    return decode(text)
  })
  const created = vi.spyOn(URL, 'createObjectURL')

  expect(await loadLocalImageAbsolutePath('/tmp/shot.png')).toBeNull()
  expect(created).not.toHaveBeenCalled()

  expect(await loadLocalImageAbsolutePath('/tmp/shot.png')).toMatch(/^blob:/)
})

it('bounds concurrent local image reads and skips superseded queued reads', async () => {
  const resolvers: (() => void)[] = []
  let active = 0
  let maxActive = 0
  vi.mocked(readLocalImagePreview).mockImplementation(
    () =>
      new Promise((resolve) => {
        active += 1
        maxActive = Math.max(maxActive, active)
        resolvers.push(() => {
          active -= 1
          resolve({ content: 'AAAA', isBinary: true, mimeType: 'image/png' })
        })
      })
  )

  const loads = Array.from({ length: 10 }, (_, index) =>
    loadLocalImageAbsolutePath(`/tmp/img-${index}.png`)
  )
  expect(maxActive).toBe(6)
  expect(resolvers).toHaveLength(6)

  // Invalidate while 4 reads are still queued: queued reads should be skipped when slots free up.
  invalidateLocalImageCache()
  while (resolvers.length > 0) {
    resolvers.shift()?.()
    await Promise.resolve()
  }

  const results = await Promise.all(loads)
  expect(results.every((result) => result === null)).toBe(true)
  expect(readLocalImagePreview).toHaveBeenCalledTimes(6)
})
