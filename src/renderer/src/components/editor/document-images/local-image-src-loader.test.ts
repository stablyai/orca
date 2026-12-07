import { afterEach, expect, it, vi } from 'vitest'
import { readLocalImagePreview } from './local-image-src-reader'
import { invalidateLocalImageCache, resetLocalImageCacheState } from './local-image-src-cache'
import { seedCommittedAttachmentImageBlob } from './local-image-src-seed'
import { loadLocalImageAbsolutePath } from './useLocalImageSrc'
import { chatImageAccess } from '@/lib/files/access/local-file-access'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'

vi.mock('./local-image-src-reader', () => ({ readLocalImagePreview: vi.fn() }))
vi.mock('@/diagnostics/crash-reporting/crash-breadcrumb-recorder', () => ({
  recordRendererCrashBreadcrumb: vi.fn()
}))

afterEach(() => {
  resetLocalImageCacheState()
  replaceRuntimeEnvironmentRevisions([])
  vi.mocked(readLocalImagePreview).mockReset()
  vi.restoreAllMocks()
})

const COMMITTED_PATH =
  '/srv/agent-session-attachments/11111111-2222-4333-8444-555555555555/shot.png'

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

it('shares one cache entry between composer chips and transcript tiles for committed attachments while fencing pairing and access', async () => {
  replaceRuntimeEnvironmentRevisions([{ id: 'env-1', createdAt: 1, pairingRevision: 42 }])
  vi.mocked(readLocalImagePreview)
    .mockResolvedValueOnce({ content: 'AAAA', isBinary: true, mimeType: 'image/png' })
    .mockResolvedValueOnce({ content: 'BBBB', isBinary: true, mimeType: 'image/png' })
    .mockResolvedValueOnce({ content: 'CCCC', isBinary: true, mimeType: 'image/png' })

  const composerUrl = await loadLocalImageAbsolutePath(
    COMMITTED_PATH,
    null,
    {
      target: { kind: 'environment', environmentId: 'env-1' },
      worktreeId: null,
      worktreePath: null
    },
    chatImageAccess()
  )
  const transcriptUrl = await loadLocalImageAbsolutePath(
    COMMITTED_PATH,
    'ssh-conn-1',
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

  // A different pairing revision must never reuse a previous host's cached entry.
  const repairedUrl = await loadLocalImageAbsolutePath(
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
  expect(repairedUrl).not.toBe(composerUrl)
  expect(readLocalImagePreview).toHaveBeenCalledTimes(2)

  // A different access kind must not reuse the chat-image entry.
  const defaultAccessUrl = await loadLocalImageAbsolutePath(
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
  expect(defaultAccessUrl).not.toBe(composerUrl)
  expect(readLocalImagePreview).toHaveBeenCalledTimes(3)
})

it('builds a Blob directly from binaryBytes without invoking base64 decoding', async () => {
  const atobSpy = vi.spyOn(globalThis, 'atob')
  vi.mocked(readLocalImagePreview).mockResolvedValueOnce({
    content: '',
    binaryBytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
    isBinary: true,
    isImage: true,
    mimeType: 'image/png'
  })

  const url = await loadLocalImageAbsolutePath('/tmp/direct.png')
  expect(url).toMatch(/^blob:/)
  expect(atobSpy).not.toHaveBeenCalled()
})

it('serves seeded uploaded image blobs to transcript tiles with zero remote reads', async () => {
  replaceRuntimeEnvironmentRevisions([{ id: 'env-1', createdAt: 1, pairingRevision: 7 }])
  seedCommittedAttachmentImageBlob({
    storedPath: COMMITTED_PATH,
    blob: new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/png' }),
    runtimeContext: {
      target: { kind: 'environment', environmentId: 'env-1' },
      worktreeId: null,
      worktreePath: null,
      expectedEnvironmentPairingRevision: 7
    },
    access: chatImageAccess()
  })

  const transcriptUrl = await loadLocalImageAbsolutePath(
    COMMITTED_PATH,
    null,
    {
      target: { kind: 'environment', environmentId: 'env-1' },
      worktreeId: 'wt-9',
      worktreePath: '/workspace',
      expectedExecutionHostId: 'local',
      expectedEnvironmentPairingRevision: 7
    },
    chatImageAccess()
  )
  expect(transcriptUrl).toMatch(/^blob:/)
  expect(readLocalImagePreview).not.toHaveBeenCalled()
})

it('fences SSH identity on committed attachments while still sharing local non-SSH entries across worktrees', async () => {
  vi.mocked(readLocalImagePreview)
    .mockResolvedValueOnce({ content: 'AAAA', isBinary: true, mimeType: 'image/png' })
    .mockResolvedValueOnce({ content: 'BBBB', isBinary: true, mimeType: 'image/png' })
    .mockResolvedValueOnce({ content: 'CCCC', isBinary: true, mimeType: 'image/png' })

  const sshHostA = await loadLocalImageAbsolutePath(
    COMMITTED_PATH,
    'ssh-conn-a',
    {
      target: { kind: 'client' },
      connectionId: 'ssh-conn-a',
      expectedSshTargetId: 'target-a',
      worktreeId: 'wt-1',
      worktreePath: '/srv/a'
    },
    chatImageAccess()
  )
  const sshHostB = await loadLocalImageAbsolutePath(
    COMMITTED_PATH,
    'ssh-conn-b',
    {
      target: { kind: 'client' },
      connectionId: 'ssh-conn-b',
      expectedSshTargetId: 'target-b',
      worktreeId: 'wt-1',
      worktreePath: '/srv/b'
    },
    chatImageAccess()
  )
  expect(sshHostA).toMatch(/^blob:/)
  expect(sshHostB).toMatch(/^blob:/)
  expect(sshHostB).not.toBe(sshHostA)
  expect(readLocalImagePreview).toHaveBeenCalledTimes(2)

  // Local non-SSH reads across composer (worktreeId: null) and transcript still share one entry.
  const localComposer = await loadLocalImageAbsolutePath(
    COMMITTED_PATH,
    null,
    { target: { kind: 'client' }, worktreeId: null, worktreePath: null },
    chatImageAccess()
  )
  const localTranscript = await loadLocalImageAbsolutePath(
    COMMITTED_PATH,
    null,
    { target: { kind: 'client' }, worktreeId: 'wt-9', worktreePath: '/local/repo' },
    chatImageAccess()
  )
  expect(localTranscript).toBe(localComposer)
  expect(readLocalImagePreview).toHaveBeenCalledTimes(3)
})
