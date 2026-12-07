import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentSessionAttachmentPathUploadResult,
  AgentSessionAttachmentUploadProgressEvent
} from '../../../../../shared/agent-session/agent-session-attachments'
import {
  captureNativeChatStagedInput,
  reconcileNativeChatStagedDraft,
  releaseNativeChatStagedFiles,
  stageNativeChatDraftFile,
  startNativeChatStagedUploads
} from './native-chat-draft-attachment-staging'
import {
  getNativeChatStagedUploadState,
  retryNativeChatStagedUpload
} from './native-chat-staged-uploads'

const OWNER = {
  kind: 'runtime-session' as const,
  sessionId: 'session-1',
  environmentId: 'env-1',
  pairingRevision: 1
}

const TARGET = {
  environmentId: 'env-1',
  sessionId: 'session-1',
  expectedEnvironmentPairingRevision: 1,
  expectedEnvironmentRuntimeId: 'rt-1'
}

const uploadMocks = vi.hoisted(() => ({
  prepare: vi.fn(),
  upload: vi.fn(),
  abort: vi.fn()
}))

vi.mock('../attachments/uploads/native-chat-session-attachment-upload', () => ({
  prepareNativeChatSessionAttachmentUpload: uploadMocks.prepare,
  uploadNativeChatSessionAttachmentPaths: uploadMocks.upload,
  abortNativeChatSessionAttachmentUpload: uploadMocks.abort
}))

vi.mock('../attachments/uploads/native-chat-attachment-owner', () => ({
  resolveNativeChatRuntimeSessionAttachmentOwner: () => OWNER
}))

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('native-chat staged remote uploads', () => {
  const scope = 'structured:session-1'
  let progressListener: ((event: AgentSessionAttachmentUploadProgressEvent) => void) | null = null

  beforeEach(() => {
    uploadMocks.prepare.mockReset().mockResolvedValue({ ok: true, target: TARGET })
    uploadMocks.upload.mockReset()
    uploadMocks.abort.mockReset()
    progressListener = null
    ;(globalThis as unknown as { window?: unknown }).window = {
      api: {
        fs: {
          pathExists: vi.fn().mockResolvedValue(true),
          onAgentSessionAttachmentUploadProgress: (
            cb: (event: AgentSessionAttachmentUploadProgressEvent) => void
          ) => {
            progressListener = cb
            return () => {}
          }
        }
      }
    }
  })

  afterEach(() => {
    releaseNativeChatStagedFiles(scope)
  })

  it('starts on attach, tracks progress, joins at send, and clears on settle', async () => {
    const first = deferred<AgentSessionAttachmentPathUploadResult>()
    uploadMocks.upload.mockReturnValueOnce(first.promise)
    stageNativeChatDraftFile(scope, '/tmp/clip.mov')
    await startNativeChatStagedUploads(scope, OWNER, ['/tmp/clip.mov'])
    expect(uploadMocks.upload).toHaveBeenCalledTimes(1)
    const requestId = uploadMocks.upload.mock.calls[0]![2] as string
    expect(getNativeChatStagedUploadState('/tmp/clip.mov')).toEqual({
      status: 'uploading',
      sentBytes: 0,
      totalBytes: 0,
      requestId
    })

    progressListener?.({
      requestId: 'stale-id',
      sourcePath: '/tmp/clip.mov',
      sentBytes: 99,
      totalBytes: 100
    })
    expect(getNativeChatStagedUploadState('/tmp/clip.mov')).toMatchObject({ sentBytes: 0 })

    progressListener?.({
      requestId,
      sourcePath: '/tmp/clip.mov',
      sentBytes: 50,
      totalBytes: 100
    })
    expect(getNativeChatStagedUploadState('/tmp/clip.mov')).toMatchObject({
      sentBytes: 50,
      totalBytes: 100
    })

    const captured = captureNativeChatStagedInput(scope, {
      text: '@/tmp/clip.mov',
      attachments: []
    })
    const prepared = captured.prepare(
      { text: '@/tmp/clip.mov', attachments: [] },
      { sessionId: 'session-1', runtimeEnvironmentId: 'env-1' }
    )
    first.resolve({
      uploaded: [
        { sourcePath: '/tmp/clip.mov', path: '/host/agent-session-attachments/u1/clip.mov' }
      ],
      skipped: [],
      failed: []
    })
    const result = await prepared
    expect(uploadMocks.upload).toHaveBeenCalledTimes(1)
    expect(result.text).toBe('@/host/agent-session-attachments/u1/clip.mov')
    expect(getNativeChatStagedUploadState('/tmp/clip.mov')).toBeUndefined()
    captured.release()
  })

  it('aborts an unheld upload when its chip is removed from the draft', async () => {
    const pending = deferred<AgentSessionAttachmentPathUploadResult>()
    uploadMocks.upload.mockReturnValueOnce(pending.promise)
    stageNativeChatDraftFile(scope, '/tmp/drop.mov')
    await startNativeChatStagedUploads(scope, OWNER, ['/tmp/drop.mov'])
    const requestId = uploadMocks.upload.mock.calls[0]![2] as string

    reconcileNativeChatStagedDraft(scope, { text: '', images: [] })
    await vi.waitFor(() => expect(uploadMocks.abort).toHaveBeenCalledWith(requestId))
    expect(getNativeChatStagedUploadState('/tmp/drop.mov')).toBeUndefined()
  })

  it('marks failure, supports Retry, and keeps staged files when a failed send returns to the draft', async () => {
    uploadMocks.upload.mockRejectedValueOnce(new Error('Link dropped')).mockResolvedValueOnce({
      uploaded: [
        { sourcePath: '/tmp/shot.png', path: '/host/agent-session-attachments/u2/shot.png' }
      ],
      skipped: [],
      failed: []
    })
    stageNativeChatDraftFile(scope, '/tmp/shot.png')
    await startNativeChatStagedUploads(scope, OWNER, ['/tmp/shot.png'])
    await vi.waitFor(() =>
      expect(getNativeChatStagedUploadState('/tmp/shot.png')).toMatchObject({
        status: 'failed',
        reason: 'Link dropped'
      })
    )

    const captured = captureNativeChatStagedInput(scope, {
      text: '',
      attachments: [{ path: '/tmp/shot.png' }]
    })
    // Simulate handBack putting the image back in the draft before onSettled calls release().
    reconcileNativeChatStagedDraft(scope, {
      text: '',
      images: [{ id: 'i1', path: '/tmp/shot.png' }]
    })
    captured.release()
    expect(getNativeChatStagedUploadState('/tmp/shot.png')).toMatchObject({ status: 'failed' })

    retryNativeChatStagedUpload('/tmp/shot.png')
    await vi.waitFor(() => expect(getNativeChatStagedUploadState('/tmp/shot.png')).toBeUndefined())
    expect(uploadMocks.upload).toHaveBeenCalledTimes(2)
  })

  it('re-uploads client paths left in a persisted draft after reload', async () => {
    uploadMocks.upload.mockResolvedValueOnce({
      uploaded: [
        { sourcePath: '/tmp/reloaded.mov', path: '/host/agent-session-attachments/u3/reloaded.mov' }
      ],
      skipped: [],
      failed: []
    })
    const captured = captureNativeChatStagedInput(scope, {
      text: '@/tmp/reloaded.mov',
      attachments: []
    })
    const result = await captured.prepare(
      { text: '@/tmp/reloaded.mov', attachments: [] },
      { sessionId: 'session-1', runtimeEnvironmentId: 'env-1' }
    )
    expect(result.text).toBe('@/host/agent-session-attachments/u3/reloaded.mov')
    captured.release()
  })
})
