import { afterEach, expect, it, vi } from 'vitest'
import { readLocalImagePreview } from './local-image-src-reader'
import { invalidateLocalImageCache, resetLocalImageCacheState } from './local-image-src-cache'
import { getLocalImageCacheKey } from './local-image-src-path'
import { loadLocalImageAbsolutePath } from './useLocalImageSrc'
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
