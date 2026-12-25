// A chat attachment for a chat on a WSL host relayed through a paired Windows machine failed with
// "Unknown environment: relayed-wsl:…". Only that machine's relay reaches the host, naming it in
// `executionHost`; the machine's own socket would store the file on Windows.
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getAppEnvironment,
  hasAppEnvironment,
  setAppEnvironment
} from '#shared/app-lifecycle/app-environment'
import type { IpcHandleListener, IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY } from '#shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { toRelayedWslHostEnvironmentId } from '#shared/remote-runtime/relay/relayed-wsl-host-id'

const {
  handlers,
  snapshots,
  disconnected,
  relayed,
  ownSocket,
  direct,
  failCommit,
  cancel,
  answer
} = vi.hoisted(() => {
  const failCommit = { next: false }
  const cancelHook: { onAppend: (() => void) | null } = { onAppend: null }
  return {
    handlers: new Map<string, IpcHandleListener>(),
    snapshots: new Map<string, unknown>(),
    disconnected: new Set<string>(),
    relayed: new Array<{ method: string; envelope: unknown; send: { idlePassive?: boolean } }>(),
    ownSocket: new Array<string>(),
    direct: new Array<{ method: string; options?: { background?: boolean } }>(),
    failCommit,
    /** Cancels the upload the moment its first chunk is on the wire. */
    cancel: cancelHook,
    answer: (method: string) => {
      const meta = { runtimeId: 'wsl-runtime' }
      if (method === 'agentSessionAttachment.uploadCommit' && failCommit.next) {
        return { id: 'r', ok: false, error: { code: 'io', message: 'disk full' }, _meta: meta }
      }
      const result =
        method === 'agentSessionAttachment.uploadStart'
          ? { uploadId: 'u1' }
          : method === 'agentSessionAttachment.uploadCommit'
            ? { path: '/home/me/.orca/attachments/notes.txt', name: 'notes.txt', byteLength: 5 }
            : {}
      return { id: 'r', ok: true, result, _meta: meta }
    }
  }
})

const ipc: IpcHandleRegistrar = {
  handle: (channel, listener) => {
    handlers.set(channel, listener)
  }
}
const previousEnv = hasAppEnvironment() ? getAppEnvironment() : null
setAppEnvironment({
  getPath: () => '/data',
  getAppPath: () => '/app',
  getVersion: () => '1.0.0',
  isPackaged: () => false,
  onWillQuit: () => {},
  exit: () => {},
  getAppMetrics: () => []
})
vi.mock('../runtime-environments/connections/runtime-environment-request-connections', () => ({
  getRuntimeEnvironmentStatusSnapshot: (id: string) => snapshots.get(id) ?? null
}))
vi.mock('../runtime-environments/connections/runtime-environment-relay-link', () => ({
  clearRelayDialHolds: () => {}
}))
vi.mock(
  '../runtime-environments/connectivity/runtime-environment-manual-disconnect',
  async (actual) => ({
    ...(await actual<object>()),
    isRuntimeEnvironmentManuallyDisconnected: (id: string) => disconnected.has(id)
  })
)
vi.mock('../runtime-environments/relayed-wsl/relayed-wsl-host-connection', () => ({
  relayedWslHostConnection: () => ({
    request: async (
      method: string,
      _params: unknown,
      _timeoutMs: number,
      envelope: unknown,
      signal: AbortSignal | undefined,
      send: { idlePassive?: boolean }
    ) => {
      // Like the real socket, a call carrying a fired signal never leaves.
      signal?.throwIfAborted()
      relayed.push({ method, envelope, send })
      if (method === 'agentSessionAttachment.uploadAppend' && cancel.onAppend) {
        cancel.onAppend()
        signal?.throwIfAborted()
      }
      return answer(method)
    }
  })
}))
// The machine's own socket and stream: a relayed host's upload must never use either. A host this
// computer paired with itself ('windows') answers there.
vi.mock('../runtime-environments/requests/runtime-environment-transport-routing', () => ({
  callRuntimeEnvironment: async (
    _path: string,
    selector: string,
    method: string,
    ...rest: [unknown, unknown, unknown, unknown, { background?: boolean }?]
  ) => {
    if (selector === 'windows') {
      direct.push({ method, options: rest[4] })
      return answer(method)
    }
    ownSocket.push(method)
    return { id: 'r', ok: false, error: { code: 'wrong_host', message: 'own socket' } }
  },
  subscribeRuntimeEnvironment: async (_path: string, _selector: string, method: string) => {
    ownSocket.push(method)
    throw new Error('own stream')
  }
}))
vi.mock('#shared/remote-runtime/host-store/runtime-environment-store', () => ({
  resolveEnvironment: async (_path: string, id: string) => {
    if (id !== 'windows') {
      throw new Error(`Unknown environment: ${id}`)
    }
    return { id, name: 'Windows', pairingRevision: 3, runtimeId: 'windows-runtime' }
  }
}))
vi.mock('#shared/remote-runtime/host-catalog/runtime-environments', async (actual) => ({
  ...(await actual<object>()),
  getPreferredPairedRuntimeConnection: () => ({ endpoint: 'ws://windows' })
}))

const { registerAgentSessionAttachmentUploadHandlers } =
  await import('./agent-session-attachment-upload-ipc')
const { uploadPasteToAgentSessionAttachments, uploadBufferToAgentSessionAttachments } =
  await import('./agent-session-attachment-upload')
const { noteRelayedWslHostAnswer } =
  await import('../runtime-environments/relayed-wsl/relayed-wsl-host-runtime-ids')

const environmentId = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: 'windows',
  hostEnvironmentId: 'wsl:Ubuntu'
})
const dir = mkdtempSync(join(tmpdir(), 'orca-relayed-attachment-'))
const source = join(dir, 'notes.txt')
writeFileSync(source, 'hello')
afterAll(() => {
  if (previousEnv) {
    setAppEnvironment(previousEnv)
  }
  rmSync(dir, { recursive: true, force: true })
})

registerAgentSessionAttachmentUploadHandlers(ipc)
const upload = () =>
  Promise.resolve(
    handlers.get('fs:uploadPathsToAgentSessionAttachments')!(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: upload handler reads only event.sender EventEmitter/send/isDestroyed hooks.
      {
        sender: Object.assign(new EventEmitter(), { isDestroyed: () => false, send: () => {} })
      } as never,
      {
        environmentId,
        sessionId: 'chat-1',
        expectedEnvironmentPairingRevision: 3,
        expectedEnvironmentRuntimeId: 'wsl-runtime',
        // The host offers both; neither may pull the upload off the relay.
        pipelinedChunks: true,
        streamedUpload: true,
        paths: [source]
      }
    )
  )

beforeEach(() => {
  snapshots.clear()
  disconnected.clear()
  relayed.length = 0
  ownSocket.length = 0
  failCommit.next = false
  cancel.onAppend = null
  direct.length = 0
  // The window read the host's status through the relay before pinning uploads to its runtime.
  noteRelayedWslHostAnswer(
    { pairedEnvironmentId: 'windows', hostEnvironmentId: 'wsl:Ubuntu' },
    'windows-runtime',
    'status.get',
    { id: 's', ok: true, result: { runtimeId: 'wsl-runtime' }, _meta: { runtimeId: 'wsl-runtime' } }
  )
  snapshots.set('windows', {
    verification: 'verified',
    status: { capabilities: [RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY] }
  })
})

describe('a chat attachment for a WSL host relayed through a paired machine', () => {
  it('goes through the machine’s relay to the WSL host, and may wake it', async () => {
    await expect(upload()).resolves.toMatchObject({
      uploaded: [{ sourcePath: source, path: '/home/me/.orca/attachments/notes.txt' }],
      failed: []
    })
    expect(relayed.map(({ method }) => method)).toEqual([
      'agentSessionAttachment.uploadStart',
      'agentSessionAttachment.uploadAppend',
      'agentSessionAttachment.uploadCommit'
    ])
    for (const call of relayed) {
      expect(call.envelope).toEqual({ executionHost: 'runtime:wsl%3AUbuntu' })
      // A person's attachment: the machine may wake a host it stopped idle.
      expect(call.send.idlePassive).not.toBe(true)
    }
    expect(ownSocket).toEqual([])
  })

  it('aborts a failed upload only as a call that never wakes the host', async () => {
    failCommit.next = true
    await expect(upload()).resolves.toMatchObject({ failed: [{ reason: 'disk full' }] })
    expect(relayed.at(-1)).toMatchObject({
      method: 'agentSessionAttachment.uploadAbort',
      envelope: { executionHost: 'runtime:wsl%3AUbuntu' },
      send: { idlePassive: true }
    })
    expect(ownSocket).toEqual([])
  })

  it.each([
    [
      'unverified',
      {
        verification: 'checking',
        status: { capabilities: [RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY] }
      }
    ],
    ['without the relay', { verification: 'verified', status: { capabilities: [] } }],
    ['disconnected', null]
  ])('is refused before sending when the machine is %s', async (_case, snapshot) => {
    if (snapshot) {
      snapshots.set('windows', snapshot)
    } else {
      disconnected.add('windows')
    }
    await expect(upload()).resolves.toMatchObject({
      uploaded: [],
      failed: [{ reason: expect.stringMatching(/WSL host runs on/) }]
    })
    expect(relayed).toEqual([])
    expect(ownSocket).toEqual([])
  })

  it('stores a pasted image there too', async () => {
    await expect(
      uploadPasteToAgentSessionAttachments(
        {
          sessionId: 'chat-1',
          expectedEnvironmentPairingRevision: 3,
          expectedEnvironmentRuntimeId: 'wsl-runtime'
        },
        environmentId,
        '/data',
        Buffer.from('png'),
        'paste.png'
      )
    ).resolves.toBe('/home/me/.orca/attachments/notes.txt')
    expect(relayed.map(({ method }) => method)).toContain('agentSessionAttachment.uploadCommit')
    expect(ownSocket).toEqual([])
  })
})

describe('aborting a chat attachment upload', () => {
  const target = {
    sessionId: 'chat-1',
    expectedEnvironmentPairingRevision: 3,
    expectedEnvironmentRuntimeId: 'wsl-runtime'
  }

  it('still frees a relayed host’s upload slot when the person cancels mid-upload', async () => {
    const controller = new AbortController()
    cancel.onAppend = () => controller.abort(new Error('canceled'))
    await expect(
      uploadBufferToAgentSessionAttachments(
        { ...target, environmentId, userDataPath: '/data', signal: controller.signal },
        'notes.txt',
        Buffer.from('hello')
      )
    ).rejects.toThrow('canceled')
    // The cancel's signal has fired; the abort that cleans up must go out without it.
    expect(relayed.at(-1)).toMatchObject({
      method: 'agentSessionAttachment.uploadAbort',
      send: { idlePassive: true }
    })
  })

  it('never wakes a host this computer paired with itself', async () => {
    failCommit.next = true
    await expect(
      uploadBufferToAgentSessionAttachments(
        { ...target, environmentId: 'windows', userDataPath: '/data' },
        'notes.txt',
        Buffer.from('hello')
      )
    ).rejects.toThrow('disk full')
    expect(direct.map(({ method, options }) => [method, options?.background])).toEqual([
      ['agentSessionAttachment.uploadStart', false],
      ['agentSessionAttachment.uploadAppend', false],
      ['agentSessionAttachment.uploadCommit', false],
      ['agentSessionAttachment.uploadAbort', true]
    ])
    expect(relayed).toEqual([])
  })
})
