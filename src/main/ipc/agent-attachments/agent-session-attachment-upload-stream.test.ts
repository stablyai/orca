import { randomBytes } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, truncate, writeFile } from 'node:fs/promises'
import { once } from 'node:events'
import { connect, type Socket } from 'node:net'
import { PassThrough } from 'node:stream'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AGENT_SESSION_ATTACHMENT_MAX_BYTES } from '../../../shared/agent-session/agent-session-attachments'
import { setMainUiLanguage, translateMain } from '../../i18n/main-i18n'
import { AgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store'
import { receiveAttachmentUploadStream } from '../../native-chat/agent-session-attachments/agent-session-attachment-upload-stream-receiver'
import { advanceRuntimeEnvironmentTransportGeneration } from '../runtime-environments/connections/runtime-environment-transport-generation'
import {
  uploadBufferToAgentSessionAttachments,
  uploadExternalPathsToAgentSessionAttachments
} from './agent-session-attachment-upload'

import { listenOrcadStdioBridge } from '../../managed-server/lifecycle/orcad-stdio-bridge-listener'
import {
  applyRuntimeEnvironmentCapabilityVerdict,
  captureRuntimeEnvironmentCapabilityEvidence,
  clearRuntimeEnvironmentCapabilityEvidence
} from '../runtime-environments/connections/runtime-environment-capability-evidence'

const transport = vi.hoisted(() => ({
  call: vi.fn(),
  subscribe: vi.fn(),
  environment: vi.fn(),
  controls: new Map()
}))
vi.mock('../runtime-environments/connections/runtime-environment-connection-caches', () => ({
  sharedControlConnections: transport.controls
}))
vi.mock('../runtime-environments/requests/runtime-environment-transport-routing', () => ({
  callRuntimeEnvironment: transport.call,
  subscribeRuntimeEnvironment: transport.subscribe
}))
vi.mock('../../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  resolveEnvironment: async () =>
    transport.environment() ?? { runtimeId: 'host-process', pairingRevision: 1 }
}))

const roots: string[] = []
afterEach(async () => {
  vi.useRealTimers()
  vi.resetAllMocks()
  await setMainUiLanguage('en')
  for (const path of roots.splice(0)) {
    await rm(path, { recursive: true, force: true })
  }
})

async function connectStore({ dropEnd = false } = {}) {
  const path = await mkdtemp(join(tmpdir(), 'orca-attachment-stream-'))
  roots.push(path)
  const root = join(path, 'attachments')
  const store = new AgentSessionAttachmentStore(root, { hasSession: () => true })
  const callerKey = 'desktop'
  const meta = { runtimeId: 'host-process' }
  const target = {
    userDataPath: path,
    sessionId: 'chat',
    environmentId: 'server',
    expectedEnvironmentRuntimeId: meta.runtimeId,
    expectedEnvironmentPairingRevision: 1,
    streamedUpload: true
  }
  transport.call.mockImplementation(async (_path, _id, method, params) => {
    let result: unknown
    switch (method) {
      case 'agentSessionAttachment.uploadStart':
        result = await store.startUpload({ ...params, callerKey })
        break
      case 'agentSessionAttachment.uploadAppend':
        result = await store.appendChunk({ ...params, callerKey })
        break
      case 'agentSessionAttachment.uploadCommit':
        result = await store.commitUpload({ ...params, callerKey })
        break
      case 'agentSessionAttachment.uploadAbort':
        result = await store.abortUpload({ ...params, callerKey })
        break
      default:
        throw new Error(`Unexpected RPC: ${method}`)
    }
    return { ok: true, result, _meta: meta }
  })
  const hostEnded = Promise.withResolvers<void>()
  let sent = 0
  let written = 0
  let maxUnacked = 0
  transport.subscribe.mockImplementation(
    async (_path, _id, _method, { uploadId }, _ms, callbacks) => {
      const controller = new AbortController()
      let receive: ((bytes: Uint8Array) => void) | undefined
      void receiveAttachmentUploadStream(
        store,
        { callerKey, uploadId },
        {
          signal: controller.signal,
          registerBinaryMessageHandler(handler) {
            receive = handler
            return () => {
              receive = undefined
            }
          },
          emit(event) {
            if (event.type === 'progress') {
              written = event.written
            }
            if (event.type === 'end') {
              hostEnded.resolve()
              if (dropEnd) {
                return
              }
            }
            callbacks.onEvent({
              type: 'response',
              response: { ok: true, result: event, _meta: meta }
            })
          }
        }
      ).catch((error: Error) => callbacks.onEvent({ type: 'error', message: error.message }))
      return {
        requestId: 'upload-stream',
        sendBinary(bytes: Uint8Array) {
          sent += bytes.byteLength
          maxUnacked = Math.max(maxUnacked, sent - written)
          receive?.(Uint8Array.from(bytes))
          return true
        },
        close: () => controller.abort()
      }
    }
  )
  return { path, root, target, hostEnded: hostEnded.promise, maxUnacked: () => maxUnacked }
}

it('commits exact binary file bytes with at most 2 MiB awaiting a disk acknowledgement', async () => {
  const { path, target, maxUnacked } = await connectStore()
  const source = join(path, 'fixture.mov')
  const bytes = randomBytes(2_200_123)
  await writeFile(source, bytes)
  const result = await uploadExternalPathsToAgentSessionAttachments(target, [source])
  expect(result.failed).toEqual([])
  const stored = await readFile(result.uploaded[0]!.path)
  // Buffer#equals is one memcmp; toEqual walks the 2 MiB byte by byte and can block for 30 s on a loaded runner.
  expect(stored.byteLength).toBe(bytes.byteLength)
  expect(stored.equals(bytes)).toBe(true)
  expect(maxUnacked()).toBeLessThanOrEqual(2_097_152)
})

it('discards a buffer upload when all bytes arrive but the final event is lost', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const { root, target, hostEnded } = await connectStore({ dropEnd: true })
  const result = uploadBufferToAgentSessionAttachments(target, 'paste.png', randomBytes(262_157))
  const timedOut = expect(result).rejects.toThrow('The host stopped receiving the attachment.')
  await hostEnded
  await vi.advanceTimersByTimeAsync(60_000)
  await timedOut
  expect(await readdir(root)).toEqual([])
})

it('localizes streamed attachment upload and over-limit errors via main UI language', async () => {
  const { path, target } = await connectStore()
  const localizedTarget = { ...target, translate: translateMain }
  const runStreamFailure = async (
    uploadTarget: Parameters<typeof uploadBufferToAgentSessionAttachments>[0],
    trigger: (callbacks: { onEvent: (event: unknown) => void; onClose: () => void }) => void
  ): Promise<string> => {
    transport.subscribe.mockImplementationOnce(async (_p, _id, _m, _params, _ms, callbacks) => {
      queueMicrotask(() => trigger(callbacks))
      return { requestId: 'upload-stream', sendBinary: () => true, close: () => {} }
    })
    return uploadBufferToAgentSessionAttachments(uploadTarget, 'paste.png', Buffer.from('ok')).then(
      () => {
        throw new Error('expected upload failure')
      },
      (error: unknown) => (error instanceof Error ? error.message : String(error))
    )
  }

  await setMainUiLanguage('ja')
  expect(
    await runStreamFailure(localizedTarget, () =>
      advanceRuntimeEnvironmentTransportGeneration(target.environmentId)
    )
  ).toBe('添付ファイルのアップロード中にホストへの接続が変更されました。')
  expect(await runStreamFailure(localizedTarget, (cb) => cb.onClose())).toBe(
    '添付ファイルのアップロード中にホストへの接続が閉じられました。'
  )
  expect(
    await runStreamFailure(localizedTarget, (cb) =>
      cb.onEvent({
        type: 'response',
        response: { ok: true, result: { type: 'start' }, _meta: { runtimeId: 'restarted' } }
      })
    )
  ).toBe('添付ファイルのアップロード中にホストが再起動しました。')
  expect(
    await runStreamFailure(localizedTarget, (cb) =>
      cb.onEvent({
        type: 'response',
        response: { ok: true, result: { type: 'bogus' }, _meta: { runtimeId: 'host-process' } }
      })
    )
  ).toBe('ホストから添付ファイルのアップロードに対する予期しない応答が返されました。')

  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const subscribed = Promise.withResolvers<void>()
  transport.subscribe.mockImplementationOnce(async () => {
    subscribed.resolve()
    return {
      requestId: 'upload-stream',
      sendBinary: () => true,
      close: () => {}
    }
  })
  const stalled = uploadBufferToAgentSessionAttachments(
    localizedTarget,
    'paste.png',
    Buffer.from('ok')
  )
  const stalledMessage = expect(stalled).rejects.toThrow(
    'ホストが添付ファイルの受信を停止しました。'
  )
  await subscribed.promise
  await vi.advanceTimersByTimeAsync(60_000)
  await stalledMessage
  vi.useRealTimers()

  const oversized = join(path, 'large.bin')
  await writeFile(oversized, '')
  await truncate(oversized, AGENT_SESSION_ATTACHMENT_MAX_BYTES + 1)
  const overLimitJa = await uploadExternalPathsToAgentSessionAttachments(localizedTarget, [
    oversized
  ])
  expect(overLimitJa.failed[0]?.reason).toBe(
    '「large.bin」は 50.1 MB で、チャット添付の上限（50 MB）を超えています'
  )

  // Callers without an injected translator (headless runtime) fall back to English.
  expect(await runStreamFailure(target, (cb) => cb.onClose())).toBe(
    'The connection to the host closed during the attachment upload.'
  )
  const overLimitDefault = await uploadExternalPathsToAgentSessionAttachments(target, [oversized])
  expect(overLimitDefault.failed[0]?.reason).toBe(
    "'large.bin' is 50.1 MB, over the 50 MB chat attachment limit"
  )

  await setMainUiLanguage('en')
  expect(await runStreamFailure(localizedTarget, (cb) => cb.onClose())).toBe(
    'The connection to the host closed during the attachment upload.'
  )
  const overLimitEn = await uploadExternalPathsToAgentSessionAttachments(localizedTarget, [
    oversized
  ])
  expect(overLimitEn.failed[0]?.reason).toBe(
    "'large.bin' is 50.1 MB, over the 50 MB chat attachment limit"
  )
})

it('uses ready control for attachments only while the SSH bridge is full', async () => {
  const { path, root, target, maxUnacked } = await connectStore()
  const sockets: Socket[] = []
  const channels: PassThrough[] = []
  const bridge = await listenOrcadStdioBridge(
    {
      id: 'forward',
      connectionId: 'ssh',
      localHost: '127.0.0.1',
      localPort: 0,
      remoteHost: '127.0.0.1',
      remotePort: 6768
    },
    async () => {
      const stream = new PassThrough()
      channels.push(stream)
      stream.write('ORCA-STDIO-BRIDGE READY\n')
      return {
        channel: Object.assign(stream, {
          stdin: stream,
          stderr: new PassThrough(),
          close: () => stream.destroy()
        }),
        mode: 'raw'
      }
    }
  )
  const { localPort } = bridge.entry
  const endpoint = `ws://127.0.0.1:${localPort}`
  const id = target.environmentId
  const runtimeId = target.expectedEnvironmentRuntimeId
  const evidence = captureRuntimeEnvironmentCapabilityEvidence(id, {
    endpoint,
    hostPublicKeyB64: 'key',
    credential: { kind: 'token', deviceToken: 'token' }
  })
  applyRuntimeEnvironmentCapabilityVerdict({ evidence, verdict: 'capable', runtimeId })
  transport.environment.mockReturnValue({
    id,
    runtimeId,
    pairingRevision: 1,
    connectionDependency: 'ssh-tunnel',
    sshAccess: { localPort, sshTargetId: 'ssh' },
    endpoints: [{ endpoint, publicKeyB64: 'key', deviceToken: 'token' }]
  })
  let ready = false
  transport.controls.set(id, {
    pairingKey: evidence.pairingKey,
    connection: { isReady: () => ready }
  })
  try {
    await Promise.all(
      Array.from({ length: 8 }, async () => {
        const socket = connect(localPort, '127.0.0.1')
        sockets.push(socket)
        socket.write('x')
        await once(socket, 'data')
      })
    )
    const bytes = randomBytes(900_123)
    const source = join(path, 'image.png')
    await writeFile(source, bytes)
    const upload = () =>
      uploadExternalPathsToAgentSessionAttachments({ ...target, pipelinedChunks: true }, [source])
    transport.subscribe.mockRejectedValueOnce(new Error('stream unavailable'))
    expect((await upload()).failed).toHaveLength(1)
    expect(await readdir(root)).toEqual([])
    ready = true
    const result = await upload()
    expect(result.failed).toEqual([])
    expect((await readFile(result.uploaded[0]!.path)).equals(bytes)).toBe(true)
    expect(maxUnacked()).toBe(0)
    expect(channels).toHaveLength(8)
    const before = await readdir(root)
    const cancel = new AbortController()
    const reason = new Error('cancel after the first chunk')
    await expect(
      uploadExternalPathsToAgentSessionAttachments(
        {
          ...target,
          signal: cancel.signal,
          onProgress: ({ sentBytes }) => {
            if (sentBytes > 0) {
              cancel.abort(reason)
            }
          }
        },
        [source]
      )
    ).rejects.toBe(reason)
    expect(await readdir(root)).toEqual(before)
    const released = once(channels[0]!, 'close')
    channels[0]!.destroy()
    await released
    expect((await upload()).failed).toEqual([])
    expect(maxUnacked()).toBeGreaterThan(0)
  } finally {
    transport.controls.delete(id)
    clearRuntimeEnvironmentCapabilityEvidence(id)
    for (const socket of sockets) {
      socket.destroy()
    }
    await bridge.close()
  }
})
