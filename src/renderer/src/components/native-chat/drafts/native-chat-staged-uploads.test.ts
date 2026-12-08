import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionAttachmentPathUploadResult } from '../../../../../shared/agent-session/agent-session-attachments'
import {
  getNativeChatStagedUploadState,
  prepareStagedInputUploads,
  setNativeChatStagedUploadState,
  type StagedUploadStore
} from './native-chat-staged-uploads'

const mocks = vi.hoisted(() => ({
  prepareUpload: vi.fn(),
  uploadPaths: vi.fn(),
  abortUpload: vi.fn(),
  resolveOwner: vi.fn()
}))

vi.mock('../attachments/uploads/native-chat-session-attachment-upload', () => ({
  prepareNativeChatSessionAttachmentUpload: mocks.prepareUpload,
  uploadNativeChatSessionAttachmentPaths: mocks.uploadPaths,
  abortNativeChatSessionAttachmentUpload: mocks.abortUpload
}))

vi.mock('../attachments/uploads/native-chat-attachment-owner', () => ({
  resolveNativeChatRuntimeSessionAttachmentOwner: mocks.resolveOwner
}))

type Deferred<T> = {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const flush = async (): Promise<void> => {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

const SESSION = { sessionId: 'session-1', runtimeEnvironmentId: 'env-1' }
const OWNER = {
  kind: 'runtime-session' as const,
  environmentId: 'env-1',
  sessionId: 'session-1',
  pairingRevision: 1
}
const TARGET = {
  environmentId: 'env-1',
  sessionId: 'session-1',
  expectedEnvironmentPairingRevision: 1,
  expectedEnvironmentRuntimeId: 'runtime-1'
}

function createStore(paths: readonly string[]): StagedUploadStore {
  return {
    scope: 'scope-1',
    paths: new Set(paths),
    uploads: new Map(),
    activeRequests: new Map()
  }
}

describe('prepareStagedInputUploads', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.resolveOwner.mockReturnValue(OWNER)
  })

  it('aborts eligible unshared uploads immediately during host preparation, preserves shared uploads, and starts no new upload when setup finishes', async () => {
    const unshared = '/local/unshared.pdf'
    const shared = '/local/shared.pdf'
    const unstarted = '/local/unstarted.pdf'
    const store = createStore([unshared, shared, unstarted])
    const targetKey = JSON.stringify(TARGET)
    const uploads = new Map<string, Promise<string>>([
      [unshared, deferred<string>().promise],
      [shared, deferred<string>().promise]
    ])
    store.uploads.set(targetKey, uploads)
    store.activeRequests.set(unshared, new Set(['req-unshared']))
    store.activeRequests.set(shared, new Set(['req-shared']))
    setNativeChatStagedUploadState(unshared, {
      status: 'uploading',
      sentBytes: 10,
      totalBytes: 100,
      requestId: 'req-unshared'
    })
    setNativeChatStagedUploadState(shared, {
      status: 'uploading',
      sentBytes: 20,
      totalBytes: 100,
      requestId: 'req-shared'
    })

    const hostPrep = deferred<{ ok: true; target: typeof TARGET }>()
    mocks.prepareUpload.mockReturnValueOnce(hostPrep.promise)

    const controller = new AbortController()
    const preparing = prepareStagedInputUploads(
      () => store,
      { text: `@${unshared} @${shared} @${unstarted}` },
      [unshared, shared, unstarted],
      SESSION,
      { signal: controller.signal },
      (path) => path !== shared
    )

    await vi.waitFor(() => expect(mocks.prepareUpload).toHaveBeenCalledTimes(1))

    // Dismiss while host preparation is still in flight.
    controller.abort('dismiss')
    await expect(preparing).rejects.toThrow('Upload cancelled.')
    await vi.waitFor(() => expect(mocks.abortUpload).toHaveBeenCalledWith('req-unshared'))

    // Unshared upload cancelled immediately; shared upload untouched.
    expect(mocks.abortUpload).not.toHaveBeenCalledWith('req-shared')
    expect(store.activeRequests.has(unshared)).toBe(false)
    expect(store.activeRequests.get(shared)?.has('req-shared')).toBe(true)
    expect(uploads.has(unshared)).toBe(false)
    expect(uploads.has(shared)).toBe(true)
    expect(getNativeChatStagedUploadState(unshared)).toBeUndefined()
    expect(getNativeChatStagedUploadState(shared)?.status).toBe('uploading')

    // When host preparation finishes later, no new upload starts for the unstarted file.
    hostPrep.resolve({ ok: true, target: TARGET })
    await flush()
    expect(mocks.uploadPaths).not.toHaveBeenCalled()
    expect(uploads.has(unstarted)).toBe(false)
    expect(getNativeChatStagedUploadState(unstarted)).toBeUndefined()

    setNativeChatStagedUploadState(shared, undefined)
  })

  it('aborts unfinished unshared sibling uploads on failure while preserving completed and shared uploads', async () => {
    const fileA = '/local/fail-a.pdf'
    const fileB = '/local/slow-b.pdf'
    const fileC = '/local/done-c.pdf'
    const fileD = '/local/shared-d.pdf'
    const store = createStore([fileA, fileB, fileC, fileD])

    mocks.prepareUpload.mockResolvedValueOnce({ ok: true, target: TARGET })
    const uploadA = deferred<AgentSessionAttachmentPathUploadResult>()
    const uploadB = deferred<AgentSessionAttachmentPathUploadResult>()
    const uploadC = deferred<AgentSessionAttachmentPathUploadResult>()
    const uploadD = deferred<AgentSessionAttachmentPathUploadResult>()
    const requestIds = new Map<string, string>()

    const uploadsByPath = new Map([
      [fileA, uploadA.promise],
      [fileB, uploadB.promise],
      [fileC, uploadC.promise],
      [fileD, uploadD.promise]
    ])
    mocks.uploadPaths.mockImplementation((paths: string[], _target: unknown, requestId: string) => {
      const source = paths[0]!
      requestIds.set(source, requestId)
      return uploadsByPath.get(source)!
    })

    const preparing = prepareStagedInputUploads(
      () => store,
      { text: `@${fileA} @${fileB} @${fileC} @${fileD}` },
      [fileA, fileB, fileC, fileD],
      SESSION,
      undefined,
      (path) => path !== fileD
    )

    await vi.waitFor(() => expect(requestIds.has(fileC)).toBe(true))
    // C finishes before A fails (which also promotes queued D into an active upload slot).
    uploadC.resolve({
      uploaded: [{ sourcePath: fileC, path: '/host/done-c.pdf', sourceIndex: 0 }],
      skipped: [],
      failed: []
    })
    await vi.waitFor(() => expect(requestIds.has(fileD)).toBe(true))

    // A fails while B (unshared) and D (shared) are still uploading.
    uploadA.resolve({
      uploaded: [],
      skipped: [],
      failed: [{ sourcePath: fileA, reason: 'disk full', sourceIndex: 0 }]
    })

    await expect(preparing).rejects.toThrow('disk full')
    await vi.waitFor(() => expect(mocks.abortUpload).toHaveBeenCalledWith(requestIds.get(fileB)))

    const uploads = store.uploads.get(JSON.stringify(TARGET))
    // Unshared unfinished B was aborted and removed.
    expect(uploads?.has(fileB)).toBe(false)
    expect(getNativeChatStagedUploadState(fileB)).toBeUndefined()
    // Completed C and shared D are preserved.
    expect(uploads?.has(fileC)).toBe(true)
    expect(uploads?.has(fileD)).toBe(true)
    expect(mocks.abortUpload).not.toHaveBeenCalledWith(requestIds.get(fileD))
    expect(store.activeRequests.get(fileD)?.has(requestIds.get(fileD)!)).toBe(true)
    // Failed A keeps its failed state.
    expect(getNativeChatStagedUploadState(fileA)).toMatchObject({
      status: 'failed',
      reason: 'disk full'
    })

    setNativeChatStagedUploadState(fileA, undefined)
    setNativeChatStagedUploadState(fileD, undefined)
  })
})
