import {
  stageStructuredLaunchPrompt,
  takeBackLegacyStructuredLaunchPrompts
} from '@/lib/agent-session/launch/structured-agent-session-staged-prompt'
import { settleStructuredAgentLaunchPrompt } from '@/lib/agent-session/launch/structured-agent-session-launch-prompt'
import { nativeChatAttachmentSpans } from '../../../../../shared/native-chat/attachments/native-chat-text-attachment-references'
import { serializeNativeChatAgentReferences } from '../composer/pickers/native-chat-agent-reference-send'
import { agentReferenceToken } from '../../../../../shared/orchestration/mailbox/orchestration-agent-reference'
import { captureComposerFiles, pickedAudioFiles } from './native-chat-audio-references'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentSessionAttachmentPathUploadResult,
  AgentSessionAttachmentUploadProgressEvent
} from '../../../../../shared/agent-session/agent-session-attachments'
import {
  captureNativeChatStagedInput,
  hasNativeChatStagedFiles,
  isNativeChatStagedFileInScope,
  isNativeChatStagedUploadPath,
  moveNativeChatStagedFiles,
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
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from './native-chat-composer-draft-store'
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

const host = vi.hoisted((): { state: string; regained: Map<string, Set<() => void>> } => ({
  state: 'connected',
  regained: new Map()
}))

vi.mock('@/runtime/hosts/connections/runtime-host-connection-state', () => ({
  runtimeHostConnectionStateForEntry: () => host.state
}))

vi.mock('@/runtime/hosts/display/execution-host-display-label', () => ({
  selectExecutionHostDisplayLabel: () => 'Remote Mac'
}))

vi.mock('@/runtime/hosts/connections/runtime-host-contact-regained', () => ({
  subscribeRuntimeHostContactRegained: (environmentId: string, listener: () => void) => {
    const listeners = host.regained.get(environmentId) ?? new Set()
    host.regained.set(environmentId, listeners)
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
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
    host.state = 'connected'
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
    vi.unstubAllGlobals()
  })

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

  it('retries an upload that failed while its host was down on the reconnect edge, and no other failure', async () => {
    uploadMocks.upload.mockRejectedValue(new Error('Upload failed.'))
    stageNativeChatDraftFile(scope, '/tmp/too-big.png')
    await startNativeChatStagedUploads(scope, OWNER, ['/tmp/too-big.png'])
    await vi.waitFor(() =>
      expect(getNativeChatStagedUploadState('/tmp/too-big.png')).toMatchObject({
        status: 'failed',
        reason: 'Upload failed.'
      })
    )
    host.state = 'reconnecting'
    // The uploader reports a dropped link as a failed entry, not a rejection.
    uploadMocks.upload.mockResolvedValueOnce({
      uploaded: [],
      skipped: [],
      failed: [{ sourcePath: '/tmp/dropped.png', reason: 'Runtime environment disconnected' }]
    })
    stageNativeChatDraftFile(scope, '/tmp/dropped.png')
    await startNativeChatStagedUploads(scope, OWNER, ['/tmp/dropped.png'])
    await vi.waitFor(() =>
      expect(getNativeChatStagedUploadState('/tmp/dropped.png')).toMatchObject({
        status: 'failed',
        reason: "Can't reach Remote Mac",
        unreachable: true
      })
    )
    // A file the host itself skipped stays failed even while the host is down.
    uploadMocks.upload.mockResolvedValueOnce({
      uploaded: [],
      skipped: [{ sourcePath: '/tmp/missing.png', reason: 'missing' }],
      failed: []
    })
    stageNativeChatDraftFile(scope, '/tmp/missing.png')
    await startNativeChatStagedUploads(scope, OWNER, ['/tmp/missing.png'])
    await vi.waitFor(() =>
      expect(getNativeChatStagedUploadState('/tmp/missing.png')).toMatchObject({ status: 'failed' })
    )
    expect(getNativeChatStagedUploadState('/tmp/missing.png')).not.toHaveProperty('unreachable')
    expect(uploadMocks.upload).toHaveBeenCalledTimes(3)

    host.state = 'connected'
    uploadMocks.upload.mockReset().mockResolvedValue({
      uploaded: [
        { sourcePath: '/tmp/dropped.png', path: '/host/agent-session-attachments/u/d.png' }
      ],
      skipped: [],
      failed: []
    })
    host.regained.get(OWNER.environmentId)?.forEach((listener) => listener())
    // A second regain before the retry starts repeats nothing.
    host.regained.get(OWNER.environmentId)?.forEach((listener) => listener())
    await vi.waitFor(() =>
      expect(getNativeChatStagedUploadState('/tmp/dropped.png')).toBeUndefined()
    )
    expect(uploadMocks.upload).toHaveBeenCalledTimes(1)
    expect(uploadMocks.upload.mock.calls[0]?.[0]).toEqual(['/tmp/dropped.png'])
    expect(getNativeChatStagedUploadState('/tmp/too-big.png')).toMatchObject({ status: 'failed' })
    expect(getNativeChatStagedUploadState('/tmp/missing.png')).toMatchObject({ status: 'failed' })
    // Nothing waits on the host any more, so its watch is gone.
    expect(host.regained.get(OWNER.environmentId)?.size ?? 0).toBe(0)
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

  it('keeps both original selections when the first launch upload stops before handoff', async () => {
    let journal: string | null = null
    vi.stubGlobal('localStorage', {
      getItem: () => journal,
      setItem: (_key: string, value: string) => {
        journal = value
      },
      removeItem: () => {
        journal = null
      }
    })
    for (const stop of [true, false]) {
      const sessionId = stop ? 'stop-launch' : 'failed-launch'
      const scope = `agent-session:${sessionId}`
      const text = '@/client/a.wav then @/client/a.wav and @"/client/语 音.mp3"'
      const pickedAudio = nativeChatAttachmentSpans(text).slice(1)
      const session = { sessionId, runtimeEnvironmentId: 'env-1' }
      const uploaded = (sourcePath: string, path: string) => ({
        uploaded: [{ sourcePath, path }],
        failed: [],
        skipped: []
      })
      uploadMocks.prepare.mockResolvedValue({ ok: true, target: TARGET, audio: true })
      uploadMocks.upload.mockResolvedValueOnce(uploaded('/client/a.wav', '/host/a.wav'))
      if (!stop) {
        uploadMocks.upload.mockRejectedValueOnce(new Error('Second upload failed'))
      }
      uploadMocks.upload.mockResolvedValueOnce(uploaded('/client/语 音.mp3', '/host/语 音.mp3'))
      const sourceScope = stop ? 'pending:before-transfer' : scope
      for (const { path } of pickedAudio) {
        stageNativeChatDraftFile(sourceScope, path)
      }
      const captured = captureNativeChatStagedInput(sourceScope, { text }, pickedAudio)
      const prepare = Object.assign(
        () => captured.prepare({ text }, session, { codexAudio: true }),
        { pickedAudio }
      )
      const stagedPrompt = stageStructuredLaunchPrompt(sessionId, text, { prepare })
      try {
        if (stop) {
          expect(hasNativeChatStagedFiles(scope)).toBe(false)
          takeBackLegacyStructuredLaunchPrompts(sessionId)
        } else {
          const result = await settleStructuredAgentLaunchPrompt({
            launchResult: Promise.resolve({ sessionId, fence: 1 }),
            target: { kind: 'environment', environmentId: 'fixture' },
            options: { prompt: text },
            stagedPrompt
          })
          expect(result?.inComposer).toBe(true)
        }
        captured.release()
        const draft = readNativeChatComposerDraft(scope)
        expect(draft.text).toBe(text)
        expect(pickedAudioFiles(draft.document, draft.text).picked).toEqual(pickedAudio)
        for (const { path } of pickedAudio) {
          expect(isNativeChatStagedFileInScope(scope, path)).toBe(true)
        }
        const again = captureComposerFiles(
          scope,
          draft.document,
          { text: draft.text },
          session,
          true
        )!
        const resent = await again.prepare({ text: draft.text }, () => true)
        expect(resent.text).toBe('@/client/a.wav then @/host/a.wav and @"/host/语 音.mp3"')
        expect(resent.audioRefs?.map((ref) => ref.path)).toEqual(['/host/a.wav', '/host/语 音.mp3'])
        again.release()
      } finally {
        if (sourceScope !== scope) {
          releaseNativeChatStagedFiles(sourceScope)
        }
        releaseNativeChatStagedFiles(scope)
        resetStructuredAgentSessionSendsForTests()
      }
    }
  })

  it('retains only the selected occurrence when a pending upload returns before commit', async () => {
    const path = '/client/clip.wav'
    const text = '@/client/clip.wav and @/client/clip.wav'
    const prefix = '@/client/clip.wav and '
    const session = { sessionId: 'pending-audio', runtimeEnvironmentId: 'env-1' }
    const key = structuredAgentSessionDraftScopeKey(session.sessionId)
    const doc = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: prefix },
            {
              type: FILE_REFERENCE_NODE,
              attrs: { token: '@/client/clip.wav', path, pickedFile: true }
            }
          ]
        }
      ]
    }
    const upload = deferred<AgentSessionAttachmentPathUploadResult>()
    uploadMocks.upload.mockReturnValueOnce(upload.promise)
    stageNativeChatDraftFile(key, path)
    await startNativeChatStagedUploads(key, OWNER, [path])
    const selected = captureComposerFiles(key, doc, { text }, session, true)!
    try {
      const sent = sendStructuredAgentSessionMessage({
        sessionId: session.sessionId,
        target: { kind: 'environment', environmentId: 'env-1' },
        text,
        prepareAttachments: selected.prepare
      })!
      reconcileNativeChatStagedDraft(key, { text: '', images: [] })
      dismissStructuredAgentSessionPendingSend(sent.clientMessageId)
      expect(await sent.outcome).toBe('returned')
      selected.release()
      const draft = readNativeChatComposerDraft(key)
      const { picked } = pickedAudioFiles(draft.document, draft.text)
      expect(picked.map((span) => span.start)).toEqual([prefix.length])
      expect(isNativeChatStagedFileInScope(key, path)).toBe(true)
    } finally {
      upload.reject(new Error('Aborted'))
      updateNativeChatComposerDraft(key, { text: '', images: [], document: undefined }, 'immediate')
      releaseNativeChatStagedFiles(key)
      resetStructuredAgentSessionSendsForTests()
    }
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

  it('stages restored files under the moved scope when the draft moves during restore resolution', async () => {
    const movedScope = 'draft:moved-session'
    const statGate = deferred<{ isDirectory: boolean; size: number }>()
    const origStat = window.api.fs.stat
    window.api.fs.stat = vi.fn().mockReturnValueOnce(statGate.promise)
    uploadMocks.upload.mockImplementation(async (paths: string[]) => ({
      uploaded: paths.map((sourcePath) => ({
        sourcePath,
        path: `/host/agent-session-attachments/u/${sourcePath.split('/').pop()}`
      })),
      skipped: [],
      failed: []
    }))
    try {
      stageNativeChatDraftFile(scope, '/tmp/live.txt')
      noteRestoredNativeChatDraft(scope, {
        text: '',
        images: [{ id: 'restored-1', path: '/tmp/restored.png' }]
      })
      const captured = captureNativeChatStagedInput(scope, {
        text: '@/tmp/live.txt',
        attachments: [{ path: '/tmp/restored.png' }]
      })
      const preparePromise = captured.prepare(
        { text: '@/tmp/live.txt', attachments: [{ path: '/tmp/restored.png' }] },
        { sessionId: 'session-1', runtimeEnvironmentId: 'env-1' }
      )
      moveNativeChatStagedFiles(scope, movedScope)
      statGate.resolve({ isDirectory: false, size: 128 })
      const result = await preparePromise
      expect(result.attachments).toEqual([
        { path: '/host/agent-session-attachments/u/restored.png' }
      ])
      expect(isNativeChatStagedFileInScope(movedScope, '/tmp/restored.png')).toBe(true)
      expect(isNativeChatStagedFileInScope(scope, '/tmp/restored.png')).toBe(false)
      captured.release()
      releaseNativeChatStagedFiles(movedScope)
    } finally {
      window.api.fs.stat = origStat
    }
  })
})

it('keeps the selected file separate from matching paths in agent labels and routing notes', () => {
  const path = '/client/a.wav'
  const token = '@/client/a.wav'
  const file = { type: FILE_REFERENCE_NODE, attrs: { token, path, pickedFile: true } }
  const attrs = { label: 'see @/client/a.wav here', address: 'term_abc', hostKey: 'local' }
  const agent = { type: 'nativeChatAgentReference', attrs }
  for (const first of [true, false]) {
    const [left, right] = first ? [file, agent] : [agent, file]
    const label = agentReferenceToken(attrs)
    for (const gap of [' ', '\n\n']) {
      const content =
        gap === ' '
          ? [{ type: 'paragraph', content: [left, { type: 'text', text: gap }, right] }]
          : [
              { type: 'paragraph', content: [left] },
              { type: 'paragraph' },
              { type: 'paragraph', content: [right] }
            ]
      const document = { type: 'doc', content }
      const raw = first ? `${token}${gap}${label}` : `${label}${gap}${token}`
      const text = serializeNativeChatAgentReferences(raw, document)
      expect(pickedAudioFiles(document, text).picked.map((span) => span.start)).toEqual([
        first ? 0 : 24 + gap.length
      ])
      expect(pickedAudioFiles(document, `${text} extra`).picked).toEqual([])
    }
  }
})

it('keeps the picked occurrence when repeated agent labels are escaped and disambiguated', () => {
  const path = '/client/[短 录音].mp3'
  const token = '@"/client/[短 录音].mp3"'
  const attrs = { label: `see ${token}`, address: 'term_a', hostKey: 'local' }
  const other = { ...attrs, address: 'term_b' }
  const agent = { type: 'nativeChatAgentReference', attrs }
  const typed = { type: 'text', text: ` ${token} ` }
  const file = { type: FILE_REFERENCE_NODE, attrs: { token, path, pickedFile: true } }
  const content = [
    agent,
    typed,
    file,
    typed,
    { ...agent, attrs: other },
    { type: 'text', text: ' ' },
    agent
  ]
  const document = { type: 'doc', content: [{ type: 'paragraph', content }] }
  const label = agentReferenceToken(attrs)
  const raw = `${label}${typed.text}${token}${typed.text}${agentReferenceToken(other)} ${label}`
  const text = serializeNativeChatAgentReferences(raw, document)
  const prefix = String.raw`@see @\"/client/\[短 录音\].mp3\" (1)${typed.text}`
  expect(pickedAudioFiles(document, text).picked.map((span) => span.start)).toEqual([prefix.length])
})
