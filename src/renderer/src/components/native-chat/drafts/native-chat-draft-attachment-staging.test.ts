import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentSessionAttachmentPathUploadResult,
  AgentSessionAttachmentUploadProgressEvent
} from '../../../../../shared/agent-session/agent-session-attachments'
import {
  captureNativeChatStagedInput,
  hasNativeChatStagedFiles,
  hasRestoredNativeChatDraftPaths,
  isNativeChatStagedUploadPath,
  noteRestoredNativeChatDraft,
  reconcileNativeChatStagedDraft,
  releaseNativeChatStagedFiles,
  stageNativeChatDraftFile,
  startNativeChatStagedUploads
} from './native-chat-draft-attachment-staging'
import {
  getNativeChatStagedUploadState,
  retryNativeChatStagedUpload
} from './native-chat-staged-uploads'
import {
  clearNativeChatComposerDraftIfUnchanged,
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from './native-chat-composer-draft-store'
import { useAppStore } from '@/store/index'
import { clearDraftMemoryForTests } from './native-chat-composer-draft-memory'
import {
  hydrateNativeChatComposerDrafts,
  resetNativeChatComposerDraftLoadForTests
} from './native-chat-composer-draft-load'
import {
  nativeChatComposerDraftWritesSettled,
  resetNativeChatComposerDraftPersistenceForTests
} from './native-chat-composer-draft-persistence'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from './native-chat-composer-draft-storage'
import { structuredAgentSessionDraftScopeKey } from './native-chat-draft-scope'
import { FILE_REFERENCE_NODE } from '../composer/editor/native-chat-prompt-document-text'
import {
  dismissStructuredAgentSessionPendingSend,
  resetStructuredAgentSessionSendsForTests,
  sendStructuredAgentSessionMessage
} from '../session/structured/delivery/structured-agent-session-message-sender'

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
    vi.stubGlobal('window', {
      api: {
        fs: {
          stat: vi.fn().mockResolvedValue({ isDirectory: false }),
          onAgentSessionAttachmentUploadProgress: (
            cb: (event: AgentSessionAttachmentUploadProgressEvent) => void
          ) => {
            progressListener = cb
            return () => {}
          }
        }
      }
    })
  })

  afterEach(() => {
    releaseNativeChatStagedFiles(scope)
  })

  async function withDraftStorage(
    draftScope: string,
    run: (ctx: {
      storage: ReturnType<typeof createMemoryNativeChatComposerDraftStorage>
      restart: () => Promise<void>
    }) => Promise<void>
  ): Promise<void> {
    const storage = createMemoryNativeChatComposerDraftStorage()
    setNativeChatComposerDraftStorageForTests(storage)
    const resetMemory = (): void => {
      clearDraftMemoryForTests()
      resetNativeChatComposerDraftLoadForTests()
      resetNativeChatComposerDraftPersistenceForTests()
    }
    resetMemory()
    try {
      await hydrateNativeChatComposerDrafts()
      await run({
        storage,
        restart: async () => {
          releaseNativeChatStagedFiles(draftScope)
          resetMemory()
          await hydrateNativeChatComposerDrafts()
        }
      })
    } finally {
      releaseNativeChatStagedFiles(draftScope)
      resetStructuredAgentSessionSendsForTests()
      resetMemory()
      setNativeChatComposerDraftStorageForTests(null)
    }
  }

  it('starts on attach, tracks progress, joins at send, and clears on settle', async () => {
    const first = deferred<AgentSessionAttachmentPathUploadResult>()
    uploadMocks.upload.mockReturnValueOnce(first.promise)
    stageNativeChatDraftFile(scope, '/tmp/clip.mov')
    await startNativeChatStagedUploads(scope, OWNER, ['/tmp/clip.mov'])
    expect(uploadMocks.upload).toHaveBeenCalledTimes(1)
    const requestId = String(uploadMocks.upload.mock.calls[0]?.[2] ?? '')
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
    const requestId = String(uploadMocks.upload.mock.calls[0]?.[2] ?? '')

    reconcileNativeChatStagedDraft(scope, { text: '', images: [] })
    await vi.waitFor(() => expect(uploadMocks.abort).toHaveBeenCalledWith(requestId))
    pending.reject(new Error('Aborted'))
    await Promise.resolve()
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

  it('re-uploads restored draft images alongside newly attached files, ignoring typed paths', async () => {
    uploadMocks.upload.mockImplementation(async (paths: string[]) => ({
      uploaded: paths.map((sourcePath) => ({
        sourcePath,
        path: `/host/agent-session-attachments/u/${sourcePath.split('/').pop()}`
      })),
      skipped: [],
      failed: []
    }))
    noteRestoredNativeChatDraft(scope, {
      text: '@/etc/hosts',
      images: [{ id: 'old-1', path: '/tmp/old.png' }]
    })
    stageNativeChatDraftFile(scope, '/tmp/new.mov')
    expect(isNativeChatStagedUploadPath('/tmp/new.mov')).toBe(true)

    const captured = captureNativeChatStagedInput(scope, {
      text: '@/tmp/new.mov @/etc/hosts',
      attachments: [{ path: '/tmp/old.png' }]
    })
    const result = await captured.prepare(
      { text: '@/tmp/new.mov @/etc/hosts', attachments: [{ path: '/tmp/old.png' }] },
      { sessionId: 'session-1', runtimeEnvironmentId: 'env-1' }
    )
    expect(result.text).toBe('@/host/agent-session-attachments/u/new.mov @/etc/hosts')
    expect(result.attachments).toEqual([{ path: '/host/agent-session-attachments/u/old.png' }])
    captured.release()
    expect(isNativeChatStagedUploadPath('/tmp/old.png')).toBe(false)
    releaseNativeChatStagedFiles(scope)
    expect(isNativeChatStagedUploadPath('/tmp/new.mov')).toBe(false)
  })

  it('persists and re-uploads restored text-only staged files (acceptsImages=false paste + dropped file) without uploading typed paths', async () => {
    await withDraftStorage(scope, async ({ restart }) => {
      const pastePath = '/tmp/native-chat-pastes/paste-1.png'
      const dropPath = '/tmp/dropped-report.pdf'
      const browserToken = 'orca-browser-file:00000000-0000-0000-0000-000000000001/web.png'
      const text = `@${pastePath} @${dropPath} @${browserToken} @/etc/hosts`

      // Runtime order: composer settles @path into draft.text (images: []), then stages the file.
      updateNativeChatComposerDraft(scope, { text, images: [] }, 'immediate')
      stageNativeChatDraftFile(scope, pastePath)
      stageNativeChatDraftFile(scope, dropPath)
      stageNativeChatDraftFile(scope, browserToken)
      await nativeChatComposerDraftWritesSettled()

      await restart()
      expect(hasRestoredNativeChatDraftPaths(scope)).toBe(true)

      const uploadedPaths: string[] = []
      uploadMocks.upload.mockImplementation(async (paths: string[]) => {
        uploadedPaths.push(...paths)
        return {
          uploaded: paths.map((sourcePath) => ({
            sourcePath,
            path: `/host/agent-session-attachments/u/${sourcePath.split('/').pop()}`
          })),
          skipped: [],
          failed: []
        }
      })

      const captured = captureNativeChatStagedInput(scope, { text, attachments: [] })
      const result = await captured.prepare(
        { text, attachments: [] },
        { sessionId: 'session-1', runtimeEnvironmentId: 'env-1' }
      )
      expect(result.text).toBe(
        `@/host/agent-session-attachments/u/paste-1.png @/host/agent-session-attachments/u/dropped-report.pdf @${browserToken} @/etc/hosts`
      )
      expect(uploadedPaths.sort()).toEqual([dropPath, pastePath])
      captured.release()
    })
  })

  it('caps concurrent per-environment uploads at 3 and cancels queued chips without dispatching', async () => {
    const inflight: ReturnType<typeof deferred<AgentSessionAttachmentPathUploadResult>>[] = []
    uploadMocks.upload.mockImplementation(() => {
      const d = deferred<AgentSessionAttachmentPathUploadResult>()
      inflight.push(d)
      return d.promise
    })
    const paths = ['/tmp/f1.bin', '/tmp/f2.bin', '/tmp/f3.bin', '/tmp/f4.bin', '/tmp/f5.bin']
    paths.forEach((p) => stageNativeChatDraftFile(scope, p))
    await startNativeChatStagedUploads(scope, OWNER, paths)
    expect(uploadMocks.upload).toHaveBeenCalledTimes(3)

    // Remove queued f5 before its slot opens: never dispatched and no IPC abort needed.
    reconcileNativeChatStagedDraft(scope, {
      text: paths
        .slice(0, 4)
        .map((p) => `@${p}`)
        .join(' '),
      images: []
    })
    expect(getNativeChatStagedUploadState('/tmp/f5.bin')).toBeUndefined()

    inflight[0]!.resolve({
      uploaded: [{ sourcePath: '/tmp/f1.bin', path: '/host/agent-session-attachments/u1/f1.bin' }],
      skipped: [],
      failed: []
    })
    await vi.waitFor(() => expect(uploadMocks.upload).toHaveBeenCalledTimes(4))
    expect(uploadMocks.upload.mock.calls[3]![0]).toEqual(['/tmp/f4.bin'])
    inflight.slice(1).forEach((d) => d.reject(new Error('cleanup')))
    await Promise.resolve()
  })

  it('forwards byte progress, aborts on stall for fresh retry, and only aborts unshared uploads on dismiss', async () => {
    const first = deferred<AgentSessionAttachmentPathUploadResult>()
    const retry = deferred<AgentSessionAttachmentPathUploadResult>()
    uploadMocks.upload.mockReturnValueOnce(first.promise).mockReturnValueOnce(retry.promise)
    stageNativeChatDraftFile(scope, '/tmp/stall.mov')
    await startNativeChatStagedUploads(scope, OWNER, ['/tmp/stall.mov'])
    const firstRequestId = String(uploadMocks.upload.mock.calls[0]?.[2] ?? '')

    const captured = captureNativeChatStagedInput(scope, {
      text: '@/tmp/stall.mov',
      attachments: []
    })
    // Simulate composer clearing after send so only the send's lease retains the file.
    reconcileNativeChatStagedDraft(scope, { text: '', images: [] })

    const onProgress = vi.fn()
    const stallAbort = new AbortController()
    const attempt1 = captured.prepare(
      { text: '@/tmp/stall.mov', attachments: [] },
      { sessionId: 'session-1', runtimeEnvironmentId: 'env-1' },
      { onProgress, signal: stallAbort.signal }
    )
    await new Promise((resolve) => setTimeout(resolve, 0))

    progressListener?.({
      requestId: firstRequestId,
      sourcePath: '/tmp/stall.mov',
      sentBytes: 40,
      totalBytes: 100
    })
    expect(onProgress).toHaveBeenCalledTimes(1)

    // Stall aborts the hung upload and clears the cached promise so Retry starts a fresh upload.
    stallAbort.abort('stalled')
    await expect(attempt1).rejects.toThrow('Upload stalled.')
    await vi.waitFor(() => expect(uploadMocks.abort).toHaveBeenCalledWith(firstRequestId))
    expect(getNativeChatStagedUploadState('/tmp/stall.mov')).toMatchObject({
      status: 'failed',
      reason: 'Upload stalled'
    })

    // Retry starts a new upload; a second lease sharing the path prevents Dismiss from aborting it.
    const otherLease = captureNativeChatStagedInput(scope, {
      text: '@/tmp/stall.mov',
      attachments: []
    })
    const dismissShared = new AbortController()
    const attempt2 = captured.prepare(
      { text: '@/tmp/stall.mov', attachments: [] },
      { sessionId: 'session-1', runtimeEnvironmentId: 'env-1' },
      { signal: dismissShared.signal }
    )
    await vi.waitFor(() => expect(uploadMocks.upload).toHaveBeenCalledTimes(2))
    const secondRequestId = String(uploadMocks.upload.mock.calls[1]?.[2] ?? '')

    dismissShared.abort('dismiss')
    await expect(attempt2).rejects.toThrow('Upload cancelled.')
    expect(uploadMocks.abort).toHaveBeenCalledTimes(1)

    // Once no other lease retains the path, Dismiss aborts the in-flight upload and clears state.
    otherLease.release()
    const dismissUnshared = new AbortController()
    const attempt3 = captured.prepare(
      { text: '@/tmp/stall.mov', attachments: [] },
      { sessionId: 'session-1', runtimeEnvironmentId: 'env-1' },
      { signal: dismissUnshared.signal }
    )
    await Promise.resolve()
    await Promise.resolve()
    dismissUnshared.abort('dismiss')
    await expect(attempt3).rejects.toThrow('Upload cancelled.')
    await vi.waitFor(() => expect(uploadMocks.abort).toHaveBeenCalledWith(secondRequestId))
    expect(getNativeChatStagedUploadState('/tmp/stall.mov')).toBeUndefined()
    captured.release()
    first.reject(new Error('aborted'))
    retry.reject(new Error('aborted'))
    await Promise.resolve()
  })

  it('handles progress in O(1) per event regardless of batch size and ignores late sibling completions after rejection', async () => {
    const measureReadsForBatch = async (count: number): Promise<number> => {
      const batchScope = `structured:batch-${count}`
      const paths = Array.from({ length: count }, (_, i) => `/tmp/batch-${count}-${i}.bin`)
      const inflight: ReturnType<typeof deferred<AgentSessionAttachmentPathUploadResult>>[] = []
      uploadMocks.upload.mockImplementation(() => {
        const d = deferred<AgentSessionAttachmentPathUploadResult>()
        inflight.push(d)
        return d.promise
      })
      paths.forEach((p) => stageNativeChatDraftFile(batchScope, p))
      const text = paths.map((p) => `@${p}`).join(' ')
      const captured = captureNativeChatStagedInput(batchScope, { text, attachments: [] })
      const onProgress = vi.fn()
      const pending = captured.prepare(
        { text, attachments: [] },
        { sessionId: 'session-1', runtimeEnvironmentId: 'env-1' },
        { onProgress }
      )
      await new Promise((resolve) => setTimeout(resolve, 0))
      const firstRequestId = String(uploadMocks.upload.mock.calls[0]?.[2] ?? '')
      const mapGetSpy = vi.spyOn(Map.prototype, 'get')
      progressListener?.({
        requestId: firstRequestId,
        sourcePath: paths[0]!,
        sentBytes: 50,
        totalBytes: 100
      })
      const reads = mapGetSpy.mock.calls.length
      mapGetSpy.mockRestore()
      expect(onProgress).toHaveBeenCalledTimes(1)

      // Reject file 0, then complete sibling file 1 later: must not fire onProgress after rejection.
      onProgress.mockClear()
      inflight[0]!.reject(new Error('file 0 failed'))
      await expect(pending).rejects.toThrow('file 0 failed')
      inflight[1]!.resolve({
        uploaded: [{ sourcePath: paths[1]!, path: `/host/agent-session-attachments/u/${count}-1` }],
        skipped: [],
        failed: []
      })
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(onProgress).not.toHaveBeenCalled()

      captured.release()
      releaseNativeChatStagedFiles(batchScope)
      inflight.slice(2).forEach((d) => d.reject(new Error('cleanup')))
      await Promise.resolve()
      uploadMocks.upload.mockReset()
      return reads
    }

    const readsFor5 = await measureReadsForBatch(5)
    const readsFor40 = await measureReadsForBatch(40)
    expect(readsFor40).toBe(readsFor5)
  })

  it('restores a file-reference chip (not raw @path text) and clean staged state when dismissing an uploading .mov send', async () => {
    const draftScope = structuredAgentSessionDraftScopeKey('session-1')
    const movPath = '/tmp/demo-recording.mov'
    const pendingUpload = deferred<AgentSessionAttachmentPathUploadResult>()
    uploadMocks.upload.mockReturnValueOnce(pendingUpload.promise)
    stageNativeChatDraftFile(draftScope, movPath)
    await startNativeChatStagedUploads(draftScope, OWNER, [movPath])
    const requestId = String(uploadMocks.upload.mock.calls[0]?.[2] ?? '')

    const text = `@${movPath} dismiss-during-upload`
    const captured = captureNativeChatStagedInput(draftScope, { text, attachments: [] })
    const sent = sendStructuredAgentSessionMessage({
      sessionId: 'session-1',
      target: { kind: 'environment', environmentId: 'env-1' },
      text,
      prepareAttachments: (input, _isCurrent, controls) =>
        captured.prepare(input, { sessionId: 'session-1', runtimeEnvironmentId: 'env-1' }, controls)
    })
    expect(sent).not.toBeNull()
    void sent!.outcome.then(() => captured.release())
    // Simulate composer clearing after submit so only the send lease holds the file.
    reconcileNativeChatStagedDraft(draftScope, { text: '', images: [] })
    await new Promise((resolve) => setTimeout(resolve, 0))

    dismissStructuredAgentSessionPendingSend(sent!.clientMessageId)
    expect(await sent!.outcome).toBe('returned')
    await vi.waitFor(() => expect(uploadMocks.abort).toHaveBeenCalledWith(requestId))

    const restored = readNativeChatComposerDraft(draftScope)
    expect(restored.text).toBe(text)
    expect(restored.document).toEqual({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: FILE_REFERENCE_NODE, attrs: { token: `@${movPath}`, path: movPath } },
            { type: 'text', text: ' dismiss-during-upload' }
          ]
        }
      ]
    })
    expect(getNativeChatStagedUploadState(movPath)).toBeUndefined()
    expect(isNativeChatStagedUploadPath(movPath)).toBe(true)

    pendingUpload.reject(new Error('Aborted'))
    await Promise.resolve()
    updateNativeChatComposerDraft(
      draftScope,
      { text: '', images: [], document: undefined },
      'immediate'
    )
    releaseNativeChatStagedFiles(draftScope)
    resetStructuredAgentSessionSendsForTests()
  })

  it('prunes removed restored paths on draft edit while preserving snapshotted restored paths for sends captured before clear', async () => {
    await withDraftStorage(scope, async ({ restart }) => {
      const reportPath = '/tmp/report.pdf'
      const text = `keep @${reportPath}`
      const uploadedPaths: string[] = []
      uploadMocks.upload.mockImplementation(async (paths: string[]) => {
        uploadedPaths.push(...paths)
        return {
          uploaded: paths.map((sourcePath) => ({
            sourcePath,
            path: `/host/agent-session-attachments/u/${sourcePath.split('/').pop()}`
          })),
          skipped: [],
          failed: []
        }
      })

      updateNativeChatComposerDraft(scope, { text, images: [] }, 'immediate')
      stageNativeChatDraftFile(scope, reportPath)
      await nativeChatComposerDraftWritesSettled()

      // Restart #1: capture BEFORE clearing draft, then clear draft (submit flow).
      await restart()
      expect(hasRestoredNativeChatDraftPaths(scope)).toBe(true)

      const capturedBeforeClear = captureNativeChatStagedInput(scope, { text, attachments: [] })
      expect(
        clearNativeChatComposerDraftIfUnchanged(scope, readNativeChatComposerDraft(scope))
      ).toBe(true)
      expect(hasRestoredNativeChatDraftPaths(scope)).toBe(false)

      const sentResult = await capturedBeforeClear.prepare(
        { text, attachments: [] },
        { sessionId: 'session-1', runtimeEnvironmentId: 'env-1' }
      )
      expect(sentResult.text).toBe('keep @/host/agent-session-attachments/u/report.pdf')
      expect(uploadedPaths).toEqual([reportPath])
      capturedBeforeClear.release()

      // Restart #2: user deletes @/tmp/report.pdf from restored draft, then manually re-types it.
      uploadedPaths.length = 0
      uploadMocks.upload.mockClear()
      updateNativeChatComposerDraft(scope, { text, images: [] }, 'immediate')
      stageNativeChatDraftFile(scope, reportPath)
      await nativeChatComposerDraftWritesSettled()
      await restart()
      expect(hasRestoredNativeChatDraftPaths(scope)).toBe(true)

      updateNativeChatComposerDraft(scope, { text: 'keep' }, 'immediate')
      expect(hasRestoredNativeChatDraftPaths(scope)).toBe(false)

      updateNativeChatComposerDraft(scope, { text }, 'immediate')
      const capturedRetyped = captureNativeChatStagedInput(scope, { text, attachments: [] })
      const retypedResult = await capturedRetyped.prepare(
        { text, attachments: [] },
        { sessionId: 'session-1', runtimeEnvironmentId: 'env-1' }
      )
      expect(retypedResult.text).toBe(text)
      expect(uploadedPaths).toEqual([])
      expect(uploadMocks.upload).not.toHaveBeenCalled()
      capturedRetyped.release()
    })
  })

  it('preserves stagedPaths in persisted draft across dismissed send hand-back and subsequent restart', async () => {
    const draftScope = structuredAgentSessionDraftScopeKey('session-1')
    const reportPath = '/tmp/restored-report.pdf'
    const text = `@${reportPath} dismiss-restored`
    const pendingUpload = deferred<AgentSessionAttachmentPathUploadResult>()
    await withDraftStorage(draftScope, async ({ storage, restart }) => {
      updateNativeChatComposerDraft(draftScope, { text, images: [] }, 'immediate')
      stageNativeChatDraftFile(draftScope, reportPath)
      await nativeChatComposerDraftWritesSettled()

      // Restart #1: restore text-only staged path from storage.
      await restart()

      uploadMocks.upload.mockReturnValueOnce(pendingUpload.promise)
      const captured = captureNativeChatStagedInput(draftScope, { text, attachments: [] })
      const sent = sendStructuredAgentSessionMessage({
        sessionId: 'session-1',
        target: { kind: 'environment', environmentId: 'env-1' },
        text,
        prepareAttachments: (input, _isCurrent, controls) =>
          captured.prepare(
            input,
            { sessionId: 'session-1', runtimeEnvironmentId: 'env-1' },
            controls
          )
      })
      expect(sent).not.toBeNull()
      void sent!.outcome.then(() => captured.release())
      clearNativeChatComposerDraftIfUnchanged(draftScope, readNativeChatComposerDraft(draftScope))
      await vi.waitFor(() => expect(uploadMocks.upload).toHaveBeenCalledTimes(1))

      dismissStructuredAgentSessionPendingSend(sent!.clientMessageId)
      expect(await sent!.outcome).toBe('returned')
      await nativeChatComposerDraftWritesSettled()

      expect(readNativeChatComposerDraft(draftScope).stagedPaths).toEqual([reportPath])
      expect(storage.drafts.get(draftScope)?.stagedPaths).toEqual([reportPath])

      pendingUpload.reject(new Error('Aborted'))
      await Promise.resolve()

      // Restart #2: persisted stagedPaths must still restore after hand-back.
      await restart()
      expect(hasRestoredNativeChatDraftPaths(draftScope)).toBe(true)
      expect(readNativeChatComposerDraft(draftScope).stagedPaths).toEqual([reportPath])
    })
  })

  it('keeps explicitly restored stagedPaths eligible even when their path shares a paired worktree root prefix', async () => {
    const previousWorktreesByRepo = useAppStore.getState().worktreesByRepo
    useAppStore.setState({
      worktreesByRepo: {
        ...previousWorktreesByRepo,
        'repo-paired': [
          {
            id: 'wt-paired',
            repoId: 'repo-paired',
            path: '/workspace',
            head: 'abc',
            branch: 'refs/heads/main',
            isBare: false,
            isMainWorktree: true,
            displayName: 'workspace',
            comment: '',
            linkedIssue: null,
            linkedPR: null,
            linkedLinearIssue: null,
            isArchived: false,
            isUnread: false,
            isPinned: false,
            sortOrder: 0,
            lastActivityAt: 0,
            hostId: 'local'
          }
        ]
      }
    })
    try {
      const stagedClientPath = '/workspace/report.pdf'
      const legacyWorktreeImage = '/workspace/inside.png'
      const uploadedPaths: string[] = []
      uploadMocks.upload.mockImplementation(async (paths: string[]) => {
        uploadedPaths.push(...paths)
        return {
          uploaded: paths.map((sourcePath) => ({
            sourcePath,
            path: `/host/agent-session-attachments/u/${sourcePath.split('/').pop()}`
          })),
          skipped: [],
          failed: []
        }
      })

      noteRestoredNativeChatDraft(scope, {
        text: `@${stagedClientPath}`,
        images: [{ id: 'img-1', path: legacyWorktreeImage }],
        stagedPaths: [stagedClientPath]
      })

      const captured = captureNativeChatStagedInput(scope, {
        text: `@${stagedClientPath}`,
        attachments: [{ path: legacyWorktreeImage }]
      })
      const result = await captured.prepare(
        {
          text: `@${stagedClientPath}`,
          attachments: [{ path: legacyWorktreeImage }]
        },
        { sessionId: 'session-1', runtimeEnvironmentId: 'env-1', worktreeId: 'wt-paired' }
      )
      expect(uploadedPaths).toEqual([stagedClientPath])
      expect(result.text).toBe('@/host/agent-session-attachments/u/report.pdf')
      expect(result.attachments).toEqual([{ path: legacyWorktreeImage }])
      captured.release()
    } finally {
      useAppStore.setState({ worktreesByRepo: previousWorktreesByRepo })
    }
  })

  it('clears draftPaths and aborts upload when an unreconciled staged draft is cleared to undefined before lease release', async () => {
    const pending = deferred<AgentSessionAttachmentPathUploadResult>()
    uploadMocks.upload.mockReturnValueOnce(pending.promise)
    const pastePath = '/tmp/pasted-before-send.png'

    stageNativeChatDraftFile(scope, pastePath)
    await startNativeChatStagedUploads(scope, OWNER, [pastePath])
    const requestId = String(uploadMocks.upload.mock.calls[0]?.[2] ?? '')

    const captured = captureNativeChatStagedInput(scope, {
      text: '',
      attachments: [{ path: pastePath }]
    })
    reconcileNativeChatStagedDraft(scope, undefined)
    captured.release()

    expect(hasNativeChatStagedFiles(scope)).toBe(false)
    await vi.waitFor(() => expect(uploadMocks.abort).toHaveBeenCalledWith(requestId))
    pending.reject(new Error('Aborted'))
    await Promise.resolve()
    expect(getNativeChatStagedUploadState(pastePath)).toBeUndefined()
  })

  async function dismissRestoredSendBeforeStat(
    draftScope: string,
    text: string,
    attachments: readonly { kind: 'image'; path: string; previewUri: string }[]
  ): Promise<void> {
    const pendingStat = deferred<{ isDirectory: boolean; size: number; mtime: number }>()
    const statMock = vi.mocked(window.api.fs.stat)
    statMock.mockReturnValueOnce(pendingStat.promise)
    const captured = captureNativeChatStagedInput(draftScope, { text, attachments })
    const sent = sendStructuredAgentSessionMessage({
      sessionId: 'session-1',
      target: { kind: 'environment', environmentId: 'env-1' },
      text,
      ...(attachments.length ? { attachments } : {}),
      prepareAttachments: (input, _isCurrent, controls) =>
        captured.prepare(input, { sessionId: 'session-1', runtimeEnvironmentId: 'env-1' }, controls)
    })
    expect(sent).not.toBeNull()
    clearNativeChatComposerDraftIfUnchanged(draftScope, readNativeChatComposerDraft(draftScope))
    await vi.waitFor(() => expect(statMock).toHaveBeenCalledTimes(1))
    dismissStructuredAgentSessionPendingSend(sent!.clientMessageId)
    pendingStat.resolve({ isDirectory: false, size: 1, mtime: 0 })
    expect(await sent!.outcome).toBe('returned')
    captured.release()
  }

  const mockSingleUpload = (sourcePath: string, hostPath: string) =>
    uploadMocks.upload.mockResolvedValueOnce({
      uploaded: [{ sourcePath, path: hostPath }],
      skipped: [],
      failed: []
    })

  it('retains restored stagedPaths provenance for immediate re-send when dismissed before stat resolves', async () => {
    const draftScope = structuredAgentSessionDraftScopeKey('session-1')
    const reportPath = '/tmp/early-dismiss-report.pdf'
    const hostPath = '/host/agent-session-attachments/u/early-dismiss-report.pdf'
    const text = `@${reportPath} early-dismiss`
    await withDraftStorage(draftScope, async ({ restart }) => {
      updateNativeChatComposerDraft(draftScope, { text, images: [] }, 'immediate')
      stageNativeChatDraftFile(draftScope, reportPath)
      await nativeChatComposerDraftWritesSettled()
      await restart()
      expect(hasRestoredNativeChatDraftPaths(draftScope)).toBe(true)

      await dismissRestoredSendBeforeStat(draftScope, text, [])
      expect(uploadMocks.upload).not.toHaveBeenCalled()
      expect(hasNativeChatStagedFiles(draftScope)).toBe(false)
      expect(hasRestoredNativeChatDraftPaths(draftScope)).toBe(true)
      expect(readNativeChatComposerDraft(draftScope).stagedPaths).toEqual([reportPath])

      mockSingleUpload(reportPath, hostPath)
      const captured2 = captureNativeChatStagedInput(draftScope, { text, attachments: [] })
      const result = await captured2.prepare(
        { text, attachments: [] },
        { sessionId: 'session-1', runtimeEnvironmentId: 'env-1' }
      )
      expect(uploadMocks.upload).toHaveBeenCalledTimes(1)
      expect(uploadMocks.upload.mock.calls[0]?.[0]).toEqual([reportPath])
      expect(result.text).toBe(`@${hostPath} early-dismiss`)
      captured2.release()
    })
  })

  it('retains restored legacy image provenance for immediate re-send when dismissed before stat resolves', async () => {
    const draftScope = structuredAgentSessionDraftScopeKey('session-1')
    const legacyImagePath = '/tmp/legacy-shot.png'
    const hostPath = '/host/agent-session-attachments/u/legacy-shot.png'
    const text = 'check legacy image'
    await withDraftStorage(draftScope, async ({ restart }) => {
      // Save without staging to mirror a legacy persisted draft with images only (no stagedPaths).
      updateNativeChatComposerDraft(
        draftScope,
        { text, images: [{ id: 'img-1', path: legacyImagePath }] },
        'immediate'
      )
      await nativeChatComposerDraftWritesSettled()
      await restart()
      expect(hasRestoredNativeChatDraftPaths(draftScope)).toBe(true)
      expect(readNativeChatComposerDraft(draftScope).stagedPaths).toBeUndefined()

      await dismissRestoredSendBeforeStat(draftScope, text, [
        { kind: 'image', path: legacyImagePath, previewUri: '' }
      ])
      expect(uploadMocks.upload).not.toHaveBeenCalled()
      expect(hasNativeChatStagedFiles(draftScope)).toBe(false)
      expect(hasRestoredNativeChatDraftPaths(draftScope)).toBe(true)
      expect(readNativeChatComposerDraft(draftScope).stagedPaths).toBeUndefined()

      mockSingleUpload(legacyImagePath, hostPath)
      const attachments = [{ path: legacyImagePath }]
      const captured2 = captureNativeChatStagedInput(draftScope, { text, attachments })
      const result = await captured2.prepare(
        { text, attachments },
        { sessionId: 'session-1', runtimeEnvironmentId: 'env-1' }
      )
      expect(uploadMocks.upload).toHaveBeenCalledTimes(1)
      expect(uploadMocks.upload.mock.calls[0]?.[0]).toEqual([legacyImagePath])
      expect(result.attachments).toEqual([{ path: hostPath }])
      captured2.release()
    })
  })

  it('does not leak captured restored provenance into ordinary draft edits while a send is pending', async () => {
    const reportPath = '/tmp/report.pdf'
    const text = `@${reportPath}`
    await withDraftStorage(scope, async ({ restart }) => {
      updateNativeChatComposerDraft(scope, { text, images: [] }, 'immediate')
      stageNativeChatDraftFile(scope, reportPath)
      await nativeChatComposerDraftWritesSettled()
      await restart()
      expect(hasRestoredNativeChatDraftPaths(scope)).toBe(true)

      const captured = captureNativeChatStagedInput(scope, { text, attachments: [] })
      expect(
        clearNativeChatComposerDraftIfUnchanged(scope, readNativeChatComposerDraft(scope))
      ).toBe(true)
      updateNativeChatComposerDraft(
        scope,
        { text: `retyped @${reportPath}`, images: [] },
        'immediate'
      )
      captured.release()

      expect(readNativeChatComposerDraft(scope).stagedPaths).toBeUndefined()
      expect(hasRestoredNativeChatDraftPaths(scope)).toBe(false)
    })
  })
})
