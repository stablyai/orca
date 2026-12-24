import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  captureNativeChatStagedInput,
  moveNativeChatStagedFiles,
  releaseNativeChatStagedFiles,
  stageNativeChatDraftFile,
  startNativeChatStagedUploads
} from './native-chat-draft-attachment-staging'
import {
  getNativeChatStagedUploadState,
  retryNativeChatStagedUpload
} from './native-chat-staged-uploads'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { toRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
// Evaluate the host-wait module (and the store it reads) at collection time, before the
// per-test window stub is installed; its lazy load inside uploads would hang on store init.
import './native-chat-staged-upload-host-wait'

const PAIRED_ID = 'q10'
const RELAYED_ID = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: PAIRED_ID,
  hostEnvironmentId: 'wsl:orca-qa'
})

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

const ownerState = vi.hoisted(() => ({ pairingRevision: 5 }))

const progressSlot = vi.hoisted(() => ({ cb: undefined as undefined | ((event: never) => void) }))

const ownerMocks = vi.hoisted(() => ({
  resolve: vi.fn(),
  resolveScope: vi.fn(() => undefined as unknown)
}))

vi.mock('../attachments/uploads/native-chat-attachment-owner', () => ({
  resolveNativeChatRuntimeSessionAttachmentOwner: ownerMocks.resolve,
  resolveNativeChatStructuredDraftAttachmentOwner: ownerMocks.resolveScope
}))

const host = vi.hoisted((): { state: string } => ({ state: 'connected' }))

vi.mock('@/runtime/hosts/connections/runtime-host-connection-state', () => ({
  runtimeHostConnectionStateForEntry: () => host.state
}))

type UploadResult = {
  uploaded: { sourcePath: string; path: string }[]
  skipped: never[]
  failed: never[]
}

const deferredResult = () => Promise.withResolvers<UploadResult>()

const uploaded = (sourcePath: string, path: string): UploadResult => ({
  uploaded: [{ sourcePath, path }],
  skipped: [],
  failed: []
})

type TestOwner = {
  environmentId: string
  sessionId: string
  pairingRevision: number
}

const targetFor = (owner: TestOwner) => ({
  environmentId: owner.environmentId,
  sessionId: owner.sessionId,
  expectedEnvironmentPairingRevision: owner.pairingRevision,
  expectedEnvironmentRuntimeId: `rt-${owner.pairingRevision}`
})

describe('native-chat staged upload admission', () => {
  const scope = 'structured:session-1'
  const path = '/tmp/admission.png'
  const pendingTransfers = new Set<ReturnType<typeof deferredResult>>()
  const owner = {
    kind: 'runtime-session' as const,
    sessionId: 'session-1',
    environmentId: RELAYED_ID,
    pairingRevision: 4
  }

  beforeEach(() => {
    ownerState.pairingRevision = 5
    ownerMocks.resolve.mockImplementation(
      (session: { sessionId: string; runtimeEnvironmentId: string }) =>
        ({
          kind: 'runtime-session',
          sessionId: session.sessionId,
          environmentId: session.runtimeEnvironmentId,
          pairingRevision: ownerState.pairingRevision
        }) as never
    )
    ownerMocks.resolveScope.mockReturnValue(undefined)
    uploadMocks.prepare.mockReset().mockImplementation(async (o: TestOwner) => ({
      ok: true as const,
      target: targetFor(o)
    }))
    uploadMocks.upload.mockReset()
    uploadMocks.abort.mockReset()
    host.state = 'reconnecting'
    replaceRuntimeEnvironmentRevisions([{ id: PAIRED_ID, createdAt: 1, pairingRevision: 5 }], {
      retired: [],
      sameHost: [{ id: PAIRED_ID, fromRevision: 4, toRevision: 5 }]
    })
    vi.stubGlobal('window', {
      api: {
        fs: {
          stat: vi.fn().mockResolvedValue({ isDirectory: false }),
          onAgentSessionAttachmentUploadProgress: (cb: (event: never) => void) => {
            progressSlot.cb = cb
            return () => {}
          }
        }
      }
    })
  })

  afterEach(() => {
    releaseNativeChatStagedFiles(scope)
    // A failed assertion must not leave transfers pending and exhaust the upload queue.
    pendingTransfers.forEach((transfer) => transfer.resolve(uploaded('', '')))
    pendingTransfers.clear()
    replaceRuntimeEnvironmentRevisions([])
    vi.unstubAllGlobals()
  })

  const failStagedUpload = async (): Promise<void> => {
    uploadMocks.upload.mockRejectedValueOnce(new Error('Link dropped'))
    stageNativeChatDraftFile(scope, path)
    await startNativeChatStagedUploads(scope, owner, [path])
    await vi.waitFor(() =>
      expect(getNativeChatStagedUploadState(path)).toMatchObject({ status: 'failed' })
    )
    uploadMocks.upload.mockReset()
  }

  it('serializes admission across send and retry transfers for one path', async () => {
    await failStagedUpload()
    const transfers = new Map<number, ReturnType<typeof deferredResult>>()
    uploadMocks.upload.mockImplementation(
      (_paths: string[], target: { expectedEnvironmentPairingRevision: number }) => {
        const transfer = deferredResult()
        pendingTransfers.add(transfer)
        transfers.set(target.expectedEnvironmentPairingRevision, transfer)
        return transfer.promise
      }
    )
    const retryPrepare = Promise.withResolvers<unknown>()
    uploadMocks.prepare.mockImplementation(async (o: TestOwner) =>
      o.pairingRevision === 5 ? retryPrepare.promise : { ok: true as const, target: targetFor(o) }
    )

    retryNativeChatStagedUpload(path)
    // The send flow starts its transfer while the retry is still preparing.
    await startNativeChatStagedUploads(scope, { ...owner, pairingRevision: 6 }, [path])
    expect(uploadMocks.upload).toHaveBeenCalledTimes(1)

    retryPrepare.resolve({ ok: true, target: targetFor({ ...owner, pairingRevision: 5 }) })
    await new Promise((resolve) => setTimeout(resolve, 0))
    // Admission: the retry must not create a second transfer beside the send's.
    expect(uploadMocks.upload).toHaveBeenCalledTimes(1)

    transfers.get(6)?.resolve(uploaded(path, '/host/agent-session-attachments/u20/admission-6.png'))
    await vi.waitFor(() => expect(uploadMocks.upload).toHaveBeenCalledTimes(2))
    expect(uploadMocks.upload.mock.calls[1]?.[1]).toMatchObject({
      environmentId: RELAYED_ID,
      sessionId: 'session-1',
      expectedEnvironmentPairingRevision: 5
    })
    transfers.get(5)?.resolve(uploaded(path, '/host/agent-session-attachments/u20/admission-5.png'))
    await vi.waitFor(() => expect(getNativeChatStagedUploadState(path)).toBeUndefined())
  })

  it('lets only one of two waiting flows claim the path per transfer', async () => {
    stageNativeChatDraftFile(scope, path)
    const transfers = new Map<number, ReturnType<typeof deferredResult>>()
    let active = 0
    let maxActive = 0
    uploadMocks.upload.mockImplementation(
      (_paths: string[], target: { expectedEnvironmentPairingRevision: number }) => {
        const transfer = deferredResult()
        pendingTransfers.add(transfer)
        transfers.set(target.expectedEnvironmentPairingRevision, transfer)
        active += 1
        maxActive = Math.max(maxActive, active)
        void transfer.promise.then(
          () => (active -= 1),
          () => (active -= 1)
        )
        return transfer.promise
      }
    )
    const flush = async (): Promise<void> => {
      await new Promise((resolve) => setTimeout(resolve, 0))
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    await startNativeChatStagedUploads(scope, { ...owner, pairingRevision: 5 }, [path])
    expect(uploadMocks.upload).toHaveBeenCalledTimes(1)
    // Two different-target flows reach admission and wait on A's transfer.
    void startNativeChatStagedUploads(scope, { ...owner, pairingRevision: 6 }, [path])
    void startNativeChatStagedUploads(scope, { ...owner, pairingRevision: 7 }, [path])
    await flush()
    expect(uploadMocks.upload).toHaveBeenCalledTimes(1)

    transfers.get(5)?.reject(new Error('Link dropped'))
    await flush()
    // Exactly one waiter claims the path; the other must wait again.
    expect(uploadMocks.upload).toHaveBeenCalledTimes(2)
    expect(maxActive).toBe(1)
    const secondRevision: number =
      uploadMocks.upload.mock.calls[1]?.[1].expectedEnvironmentPairingRevision
    expect([6, 7]).toContain(secondRevision)
    expect(uploadMocks.upload.mock.calls[1]?.[1]).toMatchObject({
      environmentId: RELAYED_ID,
      sessionId: 'session-1'
    })

    transfers.get(secondRevision)?.reject(new Error('Link dropped'))
    await vi.waitFor(() => expect(uploadMocks.upload).toHaveBeenCalledTimes(3))
    const thirdRevision: number =
      uploadMocks.upload.mock.calls[2]?.[1].expectedEnvironmentPairingRevision
    expect(thirdRevision).toBe(secondRevision === 6 ? 7 : 6)
    expect(maxActive).toBe(1)
    transfers
      .get(thirdRevision)
      ?.resolve(uploaded(path, '/host/agent-session-attachments/u23/final.png'))
    await vi.waitFor(() => expect(getNativeChatStagedUploadState(path)).toBeUndefined())
    await flush()
    expect(uploadMocks.upload).toHaveBeenCalledTimes(3)
    expect(maxActive).toBe(1)
  })

  it('does not start a waiting transfer after its attachment is released', async () => {
    stageNativeChatDraftFile(scope, path)
    const first = deferredResult()
    pendingTransfers.add(first)
    uploadMocks.upload.mockReturnValueOnce(first.promise)
    await startNativeChatStagedUploads(scope, { ...owner, pairingRevision: 5 }, [path])
    expect(uploadMocks.upload).toHaveBeenCalledTimes(1)
    // A second flow waits on admission for the same path.
    void startNativeChatStagedUploads(scope, { ...owner, pairingRevision: 6 }, [path])
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(uploadMocks.upload).toHaveBeenCalledTimes(1)

    // The staged attachment is released while the second flow is waiting.
    releaseNativeChatStagedFiles(scope)
    first.resolve(uploaded(path, '/host/agent-session-attachments/u24/released.png'))
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(uploadMocks.upload).toHaveBeenCalledTimes(1)
  })

  it('does not upload again for the same target after the first transfer completes', async () => {
    stageNativeChatDraftFile(scope, path)
    const first = deferredResult()
    pendingTransfers.add(first)
    uploadMocks.upload.mockReturnValueOnce(first.promise)
    await startNativeChatStagedUploads(scope, { ...owner, pairingRevision: 5 }, [path])
    const secondPrepare = Promise.withResolvers<unknown>()
    uploadMocks.prepare.mockImplementationOnce(async () => secondPrepare.promise)
    void startNativeChatStagedUploads(scope, { ...owner, pairingRevision: 5 }, [path])
    first.resolve(uploaded(path, '/host/agent-session-attachments/u25/same-target.png'))
    await vi.waitFor(() => expect(getNativeChatStagedUploadState(path)).toBeUndefined())
    secondPrepare.resolve({
      ok: true,
      target: {
        environmentId: RELAYED_ID,
        sessionId: 'session-1',
        expectedEnvironmentPairingRevision: 5,
        expectedEnvironmentRuntimeId: 'rt-5'
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(uploadMocks.upload).toHaveBeenCalledTimes(1)
  })

  it('keeps same-target deduplication while a transfer is active', async () => {
    stageNativeChatDraftFile(scope, path)
    const transfer = deferredResult()
    pendingTransfers.add(transfer)
    uploadMocks.upload.mockReturnValueOnce(transfer.promise)
    const first = startNativeChatStagedUploads(scope, owner, [path])
    const second = startNativeChatStagedUploads(scope, owner, [path])
    await first
    transfer.resolve(uploaded(path, '/host/agent-session-attachments/u21/same.png'))
    await second
    expect(uploadMocks.upload).toHaveBeenCalledTimes(1)
  })

  it('admits different paths independently', async () => {
    stageNativeChatDraftFile(scope, '/tmp/admission-a.png')
    stageNativeChatDraftFile(scope, '/tmp/admission-b.png')
    const transferB = deferredResult()
    pendingTransfers.add(transferB)
    uploadMocks.upload
      .mockReturnValueOnce(deferredResult().promise)
      .mockReturnValueOnce(transferB.promise)
    await startNativeChatStagedUploads(scope, owner, ['/tmp/admission-a.png'])
    await startNativeChatStagedUploads(scope, owner, ['/tmp/admission-b.png'])
    // B starts while A is still pending: admission is per path.
    expect(uploadMocks.upload).toHaveBeenCalledTimes(2)
    transferB.resolve(uploaded('/tmp/admission-b.png', '/host/agent-session-attachments/u22/b.png'))
  })

  const flush = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))
  }

  // A blocked B transfer (rev 5) while a rev 6 send prepares A then waits for B's path.
  const startBlockedSend = async () => {
    const pathA = '/tmp/cache-a.png'
    const pathB = '/tmp/cache-b.png'
    stageNativeChatDraftFile(scope, pathA)
    stageNativeChatDraftFile(scope, pathB)
    const deferreds = new Map<string, ReturnType<typeof deferredResult>>()
    const deferredFor = (key: string) => {
      const existing = deferreds.get(key)
      if (existing) {
        return existing
      }
      const deferred = deferredResult()
      pendingTransfers.add(deferred)
      deferreds.set(key, deferred)
      return deferred
    }
    uploadMocks.upload.mockImplementation(
      (paths: string[], target: { expectedEnvironmentPairingRevision: number }) =>
        deferredFor(`${paths[0]}:${target.expectedEnvironmentPairingRevision}`).promise
    )
    await startNativeChatStagedUploads(scope, { ...owner, pairingRevision: 5 }, [pathB])
    ownerState.pairingRevision = 6
    const captured = captureNativeChatStagedInput(scope, {
      text: '',
      attachments: [{ path: pathA }, { path: pathB }]
    })
    return { captured, deferredFor, pathA, pathB }
  }

  it('rejects send preparation when a file fails while a later file waits for admission', async () => {
    const { captured, deferredFor, pathA, pathB } = await startBlockedSend()
    const prepared = captured.prepare(
      { text: '', attachments: [{ path: pathA }, { path: pathB }] },
      { sessionId: 'session-1', runtimeEnvironmentId: RELAYED_ID }
    )
    const rejection = expect(prepared).rejects.toThrow()
    await vi.waitFor(() => expect(uploadMocks.upload).toHaveBeenCalledTimes(2))
    deferredFor(`${pathA}:6`).reject(new Error('Link dropped'))
    await flush()
    deferredFor(`${pathB}:5`).resolve(uploaded(pathB, '/host/agent-session-attachments/u26/b.png'))
    await vi.waitFor(() => expect(uploadMocks.upload).toHaveBeenCalledTimes(3))
    deferredFor(`${pathB}:6`).resolve(uploaded(pathB, '/host/agent-session-attachments/u27/b.png'))
    await rejection
  })

  it('keeps a succeeded file settled when a send stalls while a later file waits', async () => {
    const { captured, deferredFor, pathA, pathB } = await startBlockedSend()
    const stall = new AbortController()
    const prepared = captured.prepare(
      { text: '', attachments: [{ path: pathA }, { path: pathB }] },
      { sessionId: 'session-1', runtimeEnvironmentId: RELAYED_ID },
      { signal: stall.signal }
    )
    await vi.waitFor(() => expect(uploadMocks.upload).toHaveBeenCalledTimes(2))
    deferredFor(`${pathA}:6`).resolve(uploaded(pathA, '/host/agent-session-attachments/u28/a.png'))
    await flush()
    expect(getNativeChatStagedUploadState(pathA)).toBeUndefined()
    stall.abort('stalled')
    deferredFor(`${pathB}:5`).resolve(uploaded(pathB, '/host/agent-session-attachments/u26/b.png'))
    await expect(prepared).rejects.toThrow('Upload stalled.')
    expect(getNativeChatStagedUploadState(pathA)).toBeUndefined()
  })

  it('does not claim a path released from the merged scope while waiting', async () => {
    const destScope = 'structured:session-2'
    stageNativeChatDraftFile(destScope, path)
    const first = deferredResult()
    pendingTransfers.add(first)
    uploadMocks.upload.mockReturnValueOnce(first.promise)
    await startNativeChatStagedUploads(destScope, { ...owner, pairingRevision: 5 }, [path])
    // The waiting flow captures the destination store before any merge.
    void startNativeChatStagedUploads(destScope, { ...owner, pairingRevision: 6 }, [path])
    await flush()
    expect(uploadMocks.upload).toHaveBeenCalledTimes(1)
    // Merging session-1 into the destination makes session-1's store canonical; releasing
    // the destination then edits only that canonical store.
    stageNativeChatDraftFile(scope, '/tmp/dummy.png')
    moveNativeChatStagedFiles(scope, destScope)
    releaseNativeChatStagedFiles(destScope)
    first.resolve(uploaded(path, '/host/agent-session-attachments/u29/merged.png'))
    await flush()
    expect(uploadMocks.upload).toHaveBeenCalledTimes(1)
  })

  const deferredForRevision = (registry: Map<number, ReturnType<typeof deferredResult>>) => {
    return (revision: number) => {
      const existing = registry.get(revision)
      if (existing) {
        return existing
      }
      const deferred = deferredResult()
      pendingTransfers.add(deferred)
      registry.set(revision, deferred)
      return deferred
    }
  }

  it('adopts the winning same-target transfer created while waiting', async () => {
    stageNativeChatDraftFile(scope, path)
    const deferreds = new Map<number, ReturnType<typeof deferredResult>>()
    const deferredFor = deferredForRevision(deferreds)
    uploadMocks.upload.mockImplementation(
      (_paths: string[], target: { expectedEnvironmentPairingRevision: number }) =>
        deferredFor(target.expectedEnvironmentPairingRevision).promise
    )
    await startNativeChatStagedUploads(scope, { ...owner, pairingRevision: 5 }, [path])
    ownerState.pairingRevision = 6
    const text = `@${path}`
    const winner = captureNativeChatStagedInput(scope, { text, attachments: [] })
    const winnerPrepared = winner.prepare(
      { text, attachments: [] },
      { sessionId: 'session-1', runtimeEnvironmentId: RELAYED_ID }
    )
    await flush()
    const waiter = captureNativeChatStagedInput(scope, { text, attachments: [] })
    const waiterPrepared = waiter.prepare(
      { text, attachments: [] },
      { sessionId: 'session-1', runtimeEnvironmentId: RELAYED_ID }
    )
    await flush()
    expect(uploadMocks.upload).toHaveBeenCalledTimes(1)
    deferredFor(5).resolve(uploaded(path, '/host/agent-session-attachments/u34/holder.png'))
    await vi.waitFor(() => expect(uploadMocks.upload).toHaveBeenCalledTimes(2))
    deferredFor(6).resolve(uploaded(path, '/host/agent-session-attachments/u35/adopted.png'))
    await expect(winnerPrepared).resolves.toMatchObject({
      text: '@/host/agent-session-attachments/u35/adopted.png'
    })
    await expect(waiterPrepared).resolves.toMatchObject({
      text: '@/host/agent-session-attachments/u35/adopted.png'
    })
    expect(uploadMocks.upload).toHaveBeenCalledTimes(2)
  })

  it('stops a stalled waiter promptly without cancelling the winning flow', async () => {
    stageNativeChatDraftFile(scope, path)
    const deferreds = new Map<number, ReturnType<typeof deferredResult>>()
    const deferredFor = deferredForRevision(deferreds)
    uploadMocks.upload.mockImplementation(
      (_paths: string[], target: { expectedEnvironmentPairingRevision: number }) =>
        deferredFor(target.expectedEnvironmentPairingRevision).promise
    )
    await startNativeChatStagedUploads(scope, { ...owner, pairingRevision: 5 }, [path])
    ownerState.pairingRevision = 6
    const loserStall = new AbortController()
    const loser = captureNativeChatStagedInput(scope, { text: `@${path}`, attachments: [] })
    const loserPrepared = loser.prepare(
      { text: `@${path}`, attachments: [] },
      { sessionId: 'session-1', runtimeEnvironmentId: RELAYED_ID },
      { signal: loserStall.signal }
    )
    let loserSettled = false
    void loserPrepared.then(
      () => (loserSettled = true),
      () => (loserSettled = true)
    )
    const loserRejection = expect(loserPrepared).rejects.toThrow('Upload stalled.')
    const winner = captureNativeChatStagedInput(scope, { text: `@${path}`, attachments: [] })
    const winnerPrepared = winner.prepare(
      { text: `@${path}`, attachments: [] },
      { sessionId: 'session-1', runtimeEnvironmentId: RELAYED_ID }
    )
    await flush()
    expect(uploadMocks.upload).toHaveBeenCalledTimes(1)
    loserStall.abort('stalled')
    await flush()
    // The loser stops waiting immediately instead of lingering behind the holder.
    expect(loserSettled).toBe(true)
    await loserRejection
    deferredFor(5).resolve(uploaded(path, '/host/agent-session-attachments/u36/holder.png'))
    await vi.waitFor(() => expect(uploadMocks.upload).toHaveBeenCalledTimes(2))
    const winnerRequestId = uploadMocks.upload.mock.calls[1]?.[2]
    expect(uploadMocks.abort).not.toHaveBeenCalledWith(winnerRequestId)
    deferredFor(6).resolve(uploaded(path, '/host/agent-session-attachments/u37/winner.png'))
    await expect(winnerPrepared).resolves.toMatchObject({
      text: '@/host/agent-session-attachments/u37/winner.png'
    })
    expect(uploadMocks.upload).toHaveBeenCalledTimes(2)
  })

  it('forwards progress while a later file waits for admission', async () => {
    const { captured, deferredFor, pathA, pathB } = await startBlockedSend()
    const onProgress = vi.fn()
    const prepared = captured.prepare(
      { text: '', attachments: [{ path: pathA }, { path: pathB }] },
      { sessionId: 'session-1', runtimeEnvironmentId: RELAYED_ID },
      { onProgress }
    )
    await vi.waitFor(() => expect(uploadMocks.upload).toHaveBeenCalledTimes(2))
    const requestId = uploadMocks.upload.mock.calls[1]?.[2]
    progressSlot.cb?.({
      sourcePath: pathA,
      sentBytes: 10,
      totalBytes: 100,
      requestId
    } as never)
    await flush()
    expect(onProgress).toHaveBeenCalled()
    deferredFor(`${pathA}:6`).resolve(uploaded(pathA, '/host/agent-session-attachments/u38/a.png'))
    deferredFor(`${pathB}:5`).resolve(uploaded(pathB, '/host/agent-session-attachments/u39/b.png'))
    await vi.waitFor(() => expect(uploadMocks.upload).toHaveBeenCalledTimes(3))
    deferredFor(`${pathB}:6`).resolve(uploaded(pathB, '/host/agent-session-attachments/u40/b.png'))
    await expect(prepared).resolves.toBeDefined()
  })
})
