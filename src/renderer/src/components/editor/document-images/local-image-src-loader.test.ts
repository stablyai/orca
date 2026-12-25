import { afterEach, expect, it, vi } from 'vitest'
import { readLocalImagePreview } from './local-image-src-reader'
import { holdLocalImageUrl } from './local-image-cache-pinning'
import { invalidateLocalImageCache, resetLocalImageCacheState } from './local-image-src-cache'
import { getLocalImageCacheKey, localImagePathToSrc } from './local-image-src-path'
import { seedCommittedAttachmentImageBlob } from './local-image-src-seed'
import { loadLocalImageAbsolutePath, loadLocalImageSrc } from './useLocalImageSrc'
import { chatImageAccess } from '@/lib/files/access/local-file-access'

vi.mock('./local-image-src-reader', () => ({ readLocalImagePreview: vi.fn() }))
vi.mock('@/diagnostics/crash-reporting/crash-breadcrumb-recorder', () => ({
  recordRendererCrashBreadcrumb: vi.fn()
}))

afterEach(() => {
  resetLocalImageCacheState()
  vi.mocked(readLocalImagePreview).mockReset()
  vi.clearAllMocks()
  vi.restoreAllMocks()
})

const COMMITTED_PATH =
  '/srv/agent-session-attachments/11111111-2222-4333-8444-555555555555/shot.png'
const COMMITTED_WINDOWS_PATH =
  'C:\\Users\\me\\AppData\\Roaming\\Orca\\agent-session-attachments\\11111111-2222-4333-8444-555555555555\\shot.png'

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

it('reuses identical bytes for a viewer opened mid-reread, but never for a tile alone', async () => {
  vi.mocked(readLocalImagePreview).mockResolvedValue({ content: 'AAAA', isBinary: true })
  const read = () => loadLocalImageAbsolutePath('/tmp/gallery.png')
  const original = await read()
  if (!original) {
    throw new Error('Expected the first read to cache an image')
  }

  invalidateLocalImageCache()
  const reread = read()
  const releaseViewer = holdLocalImageUrl(original)
  expect(await reread).toBe(original)
  releaseViewer()

  const releaseTile = holdLocalImageUrl(original, 'tile')
  invalidateLocalImageCache()
  const replacement = await read()
  expect(replacement).toMatch(/^blob:/)
  expect(replacement).not.toBe(original)
  releaseTile()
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

it('shares one cache entry between composer and transcript for committed attachments while fencing host, pairing, access, SSH, and in-worktree reads', async () => {
  vi.mocked(readLocalImagePreview).mockResolvedValue({
    content: 'AAAA',
    isBinary: true,
    mimeType: 'image/png'
  })

  const composerUrl = await loadLocalImageAbsolutePath(
    COMMITTED_PATH,
    null,
    {
      target: { kind: 'environment', environmentId: 'env-1' },
      worktreeId: null,
      worktreePath: null,
      expectedEnvironmentPairingRevision: 42
    },
    chatImageAccess()
  )
  const transcriptUrl = await loadLocalImageAbsolutePath(
    COMMITTED_PATH,
    undefined,
    {
      target: { kind: 'environment', environmentId: 'env-1' },
      worktreeId: 'wt-1',
      worktreePath: '/repo/project',
      expectedExecutionHostId: 'local',
      expectedEnvironmentPairingRevision: 42
    },
    chatImageAccess()
  )
  expect(composerUrl).toMatch(/^blob:/)
  expect(transcriptUrl).toBe(composerUrl)
  expect(readLocalImagePreview).toHaveBeenCalledTimes(1)

  // Local client composer and transcript also share one canonical entry.
  const localComposerUrl = await loadLocalImageAbsolutePath(
    COMMITTED_PATH,
    null,
    undefined,
    chatImageAccess()
  )
  const localTranscriptUrl = await loadLocalImageAbsolutePath(
    COMMITTED_PATH,
    undefined,
    {
      target: { kind: 'local' },
      worktreeId: 'wt-1',
      worktreePath: '/repo/project',
      expectedExecutionHostId: 'local'
    },
    chatImageAccess()
  )
  expect(localComposerUrl).not.toBe(composerUrl)
  expect(localTranscriptUrl).toBe(localComposerUrl)
  expect(readLocalImagePreview).toHaveBeenCalledTimes(2)

  // Fence boundaries must never collide with the canonical entry.
  const canonicalKey = getLocalImageCacheKey(
    COMMITTED_PATH,
    null,
    {
      target: { kind: 'environment', environmentId: 'env-1' },
      worktreeId: null,
      worktreePath: null,
      expectedEnvironmentPairingRevision: 42
    },
    chatImageAccess()
  )
  const otherEnvKey = getLocalImageCacheKey(
    COMMITTED_PATH,
    null,
    {
      target: { kind: 'environment', environmentId: 'env-2' },
      worktreeId: null,
      worktreePath: null,
      expectedEnvironmentPairingRevision: 42
    },
    chatImageAccess()
  )
  const otherPairingKey = getLocalImageCacheKey(
    COMMITTED_PATH,
    null,
    {
      target: { kind: 'environment', environmentId: 'env-1' },
      worktreeId: 'wt-1',
      worktreePath: '/repo/project',
      expectedEnvironmentPairingRevision: 99
    },
    chatImageAccess()
  )
  const defaultAccessKey = getLocalImageCacheKey(
    COMMITTED_PATH,
    null,
    {
      target: { kind: 'environment', environmentId: 'env-1' },
      worktreeId: 'wt-1',
      worktreePath: '/repo/project',
      expectedEnvironmentPairingRevision: 42
    },
    undefined
  )
  const externalSshFencedKey = getLocalImageCacheKey(
    COMMITTED_PATH,
    null,
    {
      target: { kind: 'environment', environmentId: 'env-1' },
      worktreeId: null,
      worktreePath: null,
      expectedExternalSshTargetId: 'ssh-a',
      expectedEnvironmentPairingRevision: 42
    },
    chatImageAccess()
  )
  const inWorktreeKey = getLocalImageCacheKey(
    COMMITTED_PATH,
    null,
    {
      target: { kind: 'environment', environmentId: 'env-1' },
      worktreeId: 'wt-root',
      worktreePath: '/srv',
      expectedEnvironmentPairingRevision: 42
    },
    chatImageAccess()
  )
  const sshAKey = getLocalImageCacheKey(COMMITTED_PATH, 'ssh-a', undefined, chatImageAccess())
  const sshBKey = getLocalImageCacheKey(COMMITTED_PATH, 'ssh-b', undefined, chatImageAccess())
  const localKey = getLocalImageCacheKey(COMMITTED_PATH, null, undefined, chatImageAccess())

  expect(
    new Set([
      canonicalKey,
      otherEnvKey,
      otherPairingKey,
      defaultAccessKey,
      externalSshFencedKey,
      inWorktreeKey,
      sshAKey,
      sshBKey,
      localKey
    ]).size
  ).toBe(9)
})

it('seeds committed POSIX and Windows attachment blobs with safe MIME normalization, budget bounds, and pairing fencing', async () => {
  const createUrlSpy = vi.spyOn(URL, 'createObjectURL')

  const untrustedBlob = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'text/html' })
  expect(
    seedCommittedAttachmentImageBlob({
      storedPath: COMMITTED_PATH,
      blob: untrustedBlob,
      environmentId: 'env-1',
      pairingRevision: 42
    })
  ).toBe(true)
  const createdArg = createUrlSpy.mock.calls[0]?.[0]
  expect(createdArg instanceof Blob ? createdArg.type : undefined).toBe('image/png')

  expect(
    seedCommittedAttachmentImageBlob({
      storedPath: COMMITTED_WINDOWS_PATH,
      blob: new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])]),
      environmentId: 'env-1',
      pairingRevision: 42
    })
  ).toBe(true)

  const posixUrl = await loadLocalImageSrc(
    localImagePathToSrc(COMMITTED_PATH),
    COMMITTED_PATH,
    undefined,
    {
      target: { kind: 'environment', environmentId: 'env-1' },
      worktreeId: 'wt-1',
      worktreePath: '/repo/project',
      expectedExecutionHostId: 'local',
      expectedEnvironmentPairingRevision: 42
    },
    chatImageAccess()
  )
  const windowsUrl = await loadLocalImageSrc(
    localImagePathToSrc(COMMITTED_WINDOWS_PATH),
    COMMITTED_WINDOWS_PATH,
    undefined,
    {
      target: { kind: 'environment', environmentId: 'env-1' },
      worktreeId: 'wt-win',
      worktreePath: 'C:\\repo\\project',
      expectedExecutionHostId: 'local',
      expectedEnvironmentPairingRevision: 42
    },
    chatImageAccess()
  )
  expect(posixUrl).toMatch(/^blob:/)
  expect(windowsUrl).toMatch(/^blob:/)
  expect(readLocalImagePreview).not.toHaveBeenCalled()

  // Seeded entries must remain fenced to their pairing revision and host.
  vi.mocked(readLocalImagePreview).mockResolvedValueOnce({
    content: 'BBBB',
    isBinary: true,
    mimeType: 'image/png'
  })
  const repairedUrl = await loadLocalImageSrc(
    localImagePathToSrc(COMMITTED_PATH),
    COMMITTED_PATH,
    undefined,
    {
      target: { kind: 'environment', environmentId: 'env-1' },
      worktreeId: 'wt-1',
      worktreePath: '/repo/project',
      expectedExecutionHostId: 'local',
      expectedEnvironmentPairingRevision: 99
    },
    chatImageAccess()
  )
  expect(repairedUrl).not.toBe(posixUrl)
  expect(readLocalImagePreview).toHaveBeenCalledTimes(1)

  // Non-committed, non-inline-image, and empty blobs are refused without creating blob URLs.
  const urlCountBeforeRefusals = createUrlSpy.mock.calls.length
  expect(
    seedCommittedAttachmentImageBlob({
      storedPath: '/tmp/not-committed.png',
      blob: untrustedBlob,
      environmentId: 'env-1',
      pairingRevision: 42
    })
  ).toBe(false)
  expect(
    seedCommittedAttachmentImageBlob({
      storedPath: '/srv/agent-session-attachments/11111111-2222-4333-8444-555555555555/vector.svg',
      blob: untrustedBlob,
      environmentId: 'env-1',
      pairingRevision: 42
    })
  ).toBe(false)
  expect(
    seedCommittedAttachmentImageBlob({
      storedPath: '/srv/agent-session-attachments/11111111-2222-4333-8444-555555555555/empty.png',
      blob: new Blob([]),
      environmentId: 'env-1',
      pairingRevision: 42
    })
  ).toBe(false)
  expect(createUrlSpy.mock.calls.length).toBe(urlCountBeforeRefusals)
})
