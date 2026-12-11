import { randomBytes } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store'
import { receiveAttachmentUploadStream } from '../../native-chat/agent-session-attachments/agent-session-attachment-upload-stream-receiver'
import {
  uploadBufferToAgentSessionAttachments,
  uploadExternalPathsToAgentSessionAttachments
} from './agent-session-attachment-upload'

const transport = vi.hoisted(() => ({ call: vi.fn(), subscribe: vi.fn() }))
vi.mock('../runtime-environments/requests/runtime-environment-transport-routing', () => ({
  callRuntimeEnvironment: transport.call,
  subscribeRuntimeEnvironment: transport.subscribe
}))
vi.mock('../../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  resolveEnvironment: async () => ({ runtimeId: 'host-process', pairingRevision: 1 })
}))

const roots: string[] = []
afterEach(async () => {
  vi.useRealTimers()
  vi.resetAllMocks()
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
