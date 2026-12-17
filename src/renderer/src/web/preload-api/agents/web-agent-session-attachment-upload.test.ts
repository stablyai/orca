import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  abortWebAgentSessionAttachmentUpload,
  uploadBrowserFilesToWebAgentSessionAttachments
} from './web-agent-session-attachment-upload'

const mocks = vi.hoisted(() => ({
  callEnvironmentEnvelope: vi.fn(),
  resolveEnvironment: vi.fn(),
  readBrowserAttachmentFile: vi.fn()
}))

vi.mock('../../runtime/client/web-runtime-calls', () => ({
  callEnvironmentEnvelope: mocks.callEnvironmentEnvelope
}))

vi.mock('../../runtime/client/web-runtime-session', () => ({
  resolveEnvironment: mocks.resolveEnvironment
}))

vi.mock('@/lib/files/drop/browser-attachment-files', () => ({
  readBrowserAttachmentFile: mocks.readBrowserAttachmentFile
}))

type Deferred<T> = {
  promise: Promise<T>
  resolve: (value: T) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

const flush = async (): Promise<void> => {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

describe('uploadBrowserFilesToWebAgentSessionAttachments', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.resolveEnvironment.mockReturnValue({
      id: 'env-1',
      pairingRevision: 1,
      createdAt: 1
    })
  })

  it('keeps uploadStart observable and calls uploadAbort when cancelled while uploadStart is in flight', async () => {
    mocks.readBrowserAttachmentFile.mockReturnValue(new File(['hello world'], 'report.txt'))

    const startReply = deferred<{
      ok: true
      result: { uploadId: string }
      _meta: { runtimeId: string }
    }>()
    mocks.callEnvironmentEnvelope.mockImplementation(
      (
        _envId: string,
        method: string,
        _params: unknown,
        _timeoutMs: number,
        _a: unknown,
        _b: unknown,
        _c: unknown,
        options?: { signal?: AbortSignal }
      ) => {
        if (method === 'agentSessionAttachment.uploadStart') {
          expect(options?.signal).toBeUndefined()
          return startReply.promise
        }
        return Promise.resolve({ ok: true, result: undefined, _meta: { runtimeId: 'rt-1' } })
      }
    )

    const uploadPromise = uploadBrowserFilesToWebAgentSessionAttachments({
      environmentId: 'env-1',
      sessionId: 'session-1',
      expectedEnvironmentPairingRevision: 1,
      expectedEnvironmentRuntimeId: 'rt-1',
      paths: ['browser-file:1'],
      requestId: 'req-in-flight-start'
    })

    await flush()
    expect(mocks.callEnvironmentEnvelope).toHaveBeenCalledTimes(1)
    expect(mocks.callEnvironmentEnvelope.mock.calls[0]?.[1]).toBe(
      'agentSessionAttachment.uploadStart'
    )

    // Cancel while uploadStart is still in flight.
    await abortWebAgentSessionAttachmentUpload({ requestId: 'req-in-flight-start' })

    // Server replies with the allocated uploadId.
    startReply.resolve({
      ok: true,
      result: { uploadId: 'upload-slot-42' },
      _meta: { runtimeId: 'rt-1' }
    })

    const result = await uploadPromise
    expect(result.uploaded).toEqual([])
    expect(result.failed).toEqual([
      { sourcePath: 'browser-file:1', reason: 'Upload cancelled.', sourceIndex: 0 }
    ])
    expect(mocks.callEnvironmentEnvelope.mock.calls.map((call) => call[1])).toEqual([
      'agentSessionAttachment.uploadStart',
      'agentSessionAttachment.uploadAbort'
    ])
    expect(mocks.callEnvironmentEnvelope.mock.calls[1]?.[2]).toEqual({
      uploadId: 'upload-slot-42'
    })
  })
})
