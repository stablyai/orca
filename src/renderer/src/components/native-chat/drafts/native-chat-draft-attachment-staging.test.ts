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
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { toRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'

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

const currentOwnerState = vi.hoisted(() => ({
  pairingRevision: 1,
  notReady: false
}))

const ownerMocks = vi.hoisted(() => ({
  // Faithful to production: echoes the requested identity, stamps the registry's revision.
  resolve: vi.fn(
    (session: { sessionId: string; runtimeEnvironmentId: string }) =>
      ({
        kind: 'runtime-session',
        sessionId: session.sessionId,
        environmentId: session.runtimeEnvironmentId,
        pairingRevision: 1
      }) as const
  ),
  resolveScope: vi.fn(() => undefined as unknown)
}))

vi.mock('../attachments/uploads/native-chat-attachment-owner', () => ({
  resolveNativeChatRuntimeSessionAttachmentOwner: ownerMocks.resolve,
  resolveNativeChatStructuredDraftAttachmentOwner: ownerMocks.resolveScope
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
    currentOwnerState.pairingRevision = 1
    currentOwnerState.notReady = false
    ownerMocks.resolve.mockReset().mockImplementation(
      (session: { sessionId: string; runtimeEnvironmentId: string }) =>
        (currentOwnerState.notReady
          ? { kind: 'not-ready' }
          : {
              kind: 'runtime-session',
              sessionId: session.sessionId,
              environmentId: session.runtimeEnvironmentId,
              pairingRevision: currentOwnerState.pairingRevision
            }) as never
    )
    ownerMocks.resolveScope.mockReset().mockReturnValue(undefined)
    replaceRuntimeEnvironmentRevisions([{ id: 'env-1', createdAt: 1, pairingRevision: 1 }])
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
    replaceRuntimeEnvironmentRevisions([])
  })

  const failStagedUpload = async (
    path: string,
    owner = OWNER,
    message = 'Link dropped'
  ): Promise<void> => {
    uploadMocks.upload.mockRejectedValueOnce(new Error(message))
    stageNativeChatDraftFile(scope, path)
    await startNativeChatStagedUploads(scope, owner, [path])
    await vi.waitFor(() =>
      expect(getNativeChatStagedUploadState(path)).toMatchObject({ status: 'failed' })
    )
  }

  const publishRevision = (id: string, revision: number, sameHost: boolean): void =>
    replaceRuntimeEnvironmentRevisions([{ id, createdAt: 1, pairingRevision: revision }], {
      retired: sameHost ? [] : [id],
      sameHost: sameHost ? [{ id, fromRevision: revision - 1, toRevision: revision }] : []
    })

  const prepareFromOwner =
    (runtimeId: (pairingRevision: number) => string) => async (owner: typeof OWNER) => ({
      ok: true as const,
      target: {
        environmentId: owner.environmentId,
        sessionId: owner.sessionId,
        expectedEnvironmentPairingRevision: owner.pairingRevision,
        expectedEnvironmentRuntimeId: runtimeId(owner.pairingRevision)
      }
    })

  const uploadedResult = (sourcePath: string, path: string) => ({
    uploaded: [{ sourcePath, path }],
    skipped: [],
    failed: []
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

  it('resolves the current runtime owner at retry after a same-host reconnect rotates the pairing', async () => {
    // Endpoint A (pairing revision 1, runtime rt-a) drops mid-upload.
    uploadMocks.prepare.mockImplementation(
      prepareFromOwner((revision) => (revision === 1 ? 'rt-a' : 'rt-b'))
    )
    await failStagedUpload(
      '/tmp/reconnect.png',
      OWNER,
      'Could not connect to the remote Orca runtime'
    )
    uploadMocks.upload.mockResolvedValueOnce(
      uploadedResult('/tmp/reconnect.png', '/host/agent-session-attachments/u3/reconnect.png')
    )
    expect(uploadMocks.upload.mock.calls[0]?.[1]).toMatchObject({
      expectedEnvironmentPairingRevision: 1,
      expectedEnvironmentRuntimeId: 'rt-a'
    })

    // The SSH tunnel reconnects on a new local port: same host, pairing revision 2.
    currentOwnerState.pairingRevision = 2
    publishRevision('env-1', 2, true)

    retryNativeChatStagedUpload('/tmp/reconnect.png')
    await vi.waitFor(() =>
      expect(getNativeChatStagedUploadState('/tmp/reconnect.png')).toBeUndefined()
    )

    // The retry prepared against the current owner, so its upload rides endpoint B's identity.
    expect(ownerMocks.resolve.mock.calls.at(-1)?.[0]).toEqual({
      sessionId: 'session-1',
      runtimeEnvironmentId: 'env-1'
    })
    expect(uploadMocks.prepare.mock.calls[1]?.[0]).toMatchObject({ pairingRevision: 2 })
    expect(uploadMocks.upload).toHaveBeenCalledTimes(2)
    expect(uploadMocks.upload.mock.calls[1]?.[1]).toMatchObject({
      environmentId: 'env-1',
      sessionId: 'session-1',
      expectedEnvironmentPairingRevision: 2,
      expectedEnvironmentRuntimeId: 'rt-b'
    })
    expect(uploadMocks.upload.mock.calls[1]?.[0]).toEqual(['/tmp/reconnect.png'])
  })

  it('does not retry onto an environment whose pairing rotated without proven same-host continuity', async () => {
    await failStagedUpload('/tmp/rotated.png')

    // The environment re-paired to an unproven different machine: revision 2, retired.
    currentOwnerState.pairingRevision = 2
    publishRevision('env-1', 2, false)

    retryNativeChatStagedUpload('/tmp/rotated.png')
    await vi.waitFor(() => expect(ownerMocks.resolve).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(uploadMocks.upload).toHaveBeenCalledTimes(1)
    expect(getNativeChatStagedUploadState('/tmp/rotated.png')).toMatchObject({ status: 'failed' })
  })

  it('does not retry into a replaced session on the same host', async () => {
    await failStagedUpload('/tmp/replaced.png')

    // Same host and pairing, but the scope's live chat is a different session now.
    ownerMocks.resolveScope.mockReturnValue({
      kind: 'runtime-session',
      sessionId: 'session-2',
      environmentId: 'env-1',
      pairingRevision: 1
    })

    retryNativeChatStagedUpload('/tmp/replaced.png')
    await vi.waitFor(() => expect(ownerMocks.resolveScope).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(uploadMocks.upload).toHaveBeenCalledTimes(1)
    expect(uploadMocks.upload.mock.calls[0]?.[1]).toMatchObject({ sessionId: 'session-1' })
    expect(getNativeChatStagedUploadState('/tmp/replaced.png')).toMatchObject({ status: 'failed' })
  })

  it('does not retry while the environment has no current owner', async () => {
    await failStagedUpload('/tmp/notready.png')

    currentOwnerState.notReady = true
    retryNativeChatStagedUpload('/tmp/notready.png')
    await vi.waitFor(() => expect(ownerMocks.resolve).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(uploadMocks.upload).toHaveBeenCalledTimes(1)
    expect(getNativeChatStagedUploadState('/tmp/notready.png')).toMatchObject({ status: 'failed' })
  })

  it('follows a paired-machine rotation for a relayed WSL host, keyed by the paired id', async () => {
    const relayedId = toRelayedWslHostEnvironmentId({
      pairedEnvironmentId: 'q10',
      hostEnvironmentId: 'wsl:orca-qa'
    })
    const relayedOwner = {
      kind: 'runtime-session' as const,
      sessionId: 'session-1',
      environmentId: relayedId,
      pairingRevision: 4
    }
    uploadMocks.prepare.mockImplementation(
      prepareFromOwner((revision) => (revision === 4 ? 'rt-a' : 'rt-b'))
    )
    await failStagedUpload(
      '/tmp/relayed.png',
      relayedOwner,
      'Could not connect to the remote Orca runtime'
    )
    uploadMocks.upload.mockResolvedValueOnce(
      uploadedResult('/tmp/relayed.png', '/host/agent-session-attachments/u4/relayed.png')
    )

    // The paired machine re-pairs (revision 4 -> 5, same host); the relayed host follows it.
    currentOwnerState.pairingRevision = 5
    publishRevision('q10', 5, true)

    retryNativeChatStagedUpload('/tmp/relayed.png')
    await vi.waitFor(() =>
      expect(getNativeChatStagedUploadState('/tmp/relayed.png')).toBeUndefined()
    )
    expect(ownerMocks.resolve.mock.calls.at(-1)?.[0]).toEqual({
      sessionId: 'session-1',
      runtimeEnvironmentId: relayedId
    })
    expect(uploadMocks.prepare.mock.calls[1]?.[0]).toMatchObject({
      environmentId: relayedId,
      pairingRevision: 5
    })
    expect(uploadMocks.upload.mock.calls[1]?.[1]).toMatchObject({
      environmentId: relayedId,
      expectedEnvironmentPairingRevision: 5,
      expectedEnvironmentRuntimeId: 'rt-b'
    })
  })

  it('re-arms the regain watch when a retry is refused for unproven continuity', async () => {
    host.state = 'reconnecting'
    await failStagedUpload('/tmp/rearm.png')
    await vi.waitFor(() =>
      expect(getNativeChatStagedUploadState('/tmp/rearm.png')).toMatchObject({
        status: 'failed',
        unreachable: true
      })
    )
    currentOwnerState.pairingRevision = 2
    publishRevision('env-1', 2, false)
    const regain = () => host.regained.get('env-1')?.forEach((listener) => listener())
    host.state = 'connected'
    regain()
    await vi.waitFor(() => expect(ownerMocks.resolve).toHaveBeenCalledTimes(1))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(uploadMocks.upload).toHaveBeenCalledTimes(1)
    // The refusal re-armed the watch: a second regain attempts the retry again.
    regain()
    await vi.waitFor(() => expect(ownerMocks.resolve).toHaveBeenCalledTimes(2))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(uploadMocks.upload).toHaveBeenCalledTimes(1)
    // Once continuity is proven, the next regain dispatches and succeeds.
    uploadMocks.upload.mockResolvedValueOnce(
      uploadedResult('/tmp/rearm.png', '/host/agent-session-attachments/u5/rearm.png')
    )
    publishRevision('env-1', 2, true)
    regain()
    await vi.waitFor(() => expect(getNativeChatStagedUploadState('/tmp/rearm.png')).toBeUndefined())
    expect(uploadMocks.upload).toHaveBeenCalledTimes(2)
  })

  it('ignores a late failure from the superseded attempt once a retry is uploading', async () => {
    const first = deferred<AgentSessionAttachmentPathUploadResult>()
    const second = deferred<AgentSessionAttachmentPathUploadResult>()
    uploadMocks.upload.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    stageNativeChatDraftFile(scope, '/tmp/late.mov')
    await startNativeChatStagedUploads(scope, OWNER, ['/tmp/late.mov'])

    const captured = captureNativeChatStagedInput(scope, {
      text: '@/tmp/late.mov',
      attachments: []
    })
    reconcileNativeChatStagedDraft(scope, { text: '', images: [] })
    const stallAbort = new AbortController()
    const attempt1 = captured.prepare(
      { text: '@/tmp/late.mov', attachments: [] },
      { sessionId: 'session-1', runtimeEnvironmentId: 'env-1' },
      { signal: stallAbort.signal }
    )
    await new Promise((resolve) => setTimeout(resolve, 0))
    stallAbort.abort('stalled')
    await expect(attempt1).rejects.toThrow('Upload stalled.')
    await vi.waitFor(() =>
      expect(getNativeChatStagedUploadState('/tmp/late.mov')).toMatchObject({ status: 'failed' })
    )

    const attempt2 = captured.prepare(
      { text: '@/tmp/late.mov', attachments: [] },
      { sessionId: 'session-1', runtimeEnvironmentId: 'env-1' }
    )
    await vi.waitFor(() => expect(uploadMocks.upload).toHaveBeenCalledTimes(2))
    const uploading = getNativeChatStagedUploadState('/tmp/late.mov')
    expect(uploading).toMatchObject({ status: 'uploading' })

    // The first attempt's transport finally answers with failure: it must not clobber attempt 2.
    first.reject(new Error('Aborted'))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(getNativeChatStagedUploadState('/tmp/late.mov')).toEqual(uploading)

    second.resolve(uploadedResult('/tmp/late.mov', '/host/agent-session-attachments/u9/late.mov'))
    await expect(attempt2).resolves.toMatchObject({
      text: '@/host/agent-session-attachments/u9/late.mov'
    })
    captured.release()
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
