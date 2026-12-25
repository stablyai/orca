// QA: a file chooser or drop on a page served from a paired Windows machine's WSL host failed with
// "Unknown environment: relayed-wsl:…". Such a host is reached only through that machine's relay,
// naming the host in `executionHost`; the machine's own socket would run the write on Windows.
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getAppEnvironment,
  hasAppEnvironment,
  setAppEnvironment
} from '../../../shared/app-lifecycle/app-environment'
import type { IpcHandleListener, IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY } from '../../../shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { toRelayedWslHostEnvironmentId } from '../../../shared/remote-runtime/relay/relayed-wsl-host-id'

// callRuntimeEnvironment(userDataPath, selector, method, params, timeout, revision, envelope, options)
type OwnSocketCall = [
  string,
  string,
  string,
  unknown,
  unknown,
  unknown,
  unknown,
  { wake?: boolean; background?: boolean } | undefined
]

const { handlers, snapshots, disconnected, relayed, ownSocket } = vi.hoisted(() => ({
  handlers: new Map<string, IpcHandleListener>(),
  snapshots: new Map<string, unknown>(),
  disconnected: new Set<string>(),
  relayed: new Array<{ method: string; params: unknown; envelope: unknown; send: unknown }>(),
  ownSocket: new Array<OwnSocketCall>()
}))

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
      params: unknown,
      _timeoutMs: number,
      envelope: unknown,
      _signal: unknown,
      send: unknown
    ) => {
      relayed.push({ method, params, envelope, send })
      return { id: 'r', ok: true, result: {}, _meta: { runtimeId: 'wsl-runtime' } }
    }
  })
}))
// The machine's own socket: a relayed host's call must never land here.
vi.mock('../runtime-environments/requests/runtime-environment-transport-routing', () => ({
  callRuntimeEnvironment: async (...args: OwnSocketCall) => {
    ownSocket.push(args)
    return { id: 'r', ok: true, result: {} }
  }
}))
vi.mock('../../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  resolveEnvironment: async (_path: string, id: string) => {
    if (id !== 'windows') {
      throw new Error(`Unknown environment: ${id}`)
    }
    return { id, name: 'Windows', pairingRevision: 3, runtimeId: 'windows-runtime' }
  }
}))
vi.mock('../../../shared/remote-runtime/host-catalog/runtime-environments', async (actual) => ({
  ...(await actual<object>()),
  getPreferredPairedRuntimeConnection: () => ({ endpoint: 'ws://windows' })
}))

const { registerFilesystemMutationHandlers } =
  await import('../filesystem/mutations/filesystem-mutations')
const { sweepAbandonedRuntimeUploadTempPath } = await import('./runtime-upload-temp-sweep')
const { noteRelayedWslHostsListed, clearRelayedWslHostIdleMarksForTests } =
  await import('../runtime-environments/relayed-wsl/relayed-wsl-host-idle-marks')

const environmentId = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: 'windows',
  hostEnvironmentId: 'wsl:Ubuntu'
})
const dir = mkdtempSync(join(tmpdir(), 'orca-relayed-upload-'))
const source = join(dir, 'photo.png')
writeFileSync(source, 'png bytes')
afterAll(() => {
  if (previousEnv) {
    setAppEnvironment(previousEnv)
  }
  rmSync(dir, { recursive: true, force: true })
})

function request(id = environmentId) {
  const stat = statSync(source)
  return {
    environmentId: id,
    sourceRootPath: source,
    entryRelativePath: '',
    expected: {
      byteLength: stat.size,
      inode: stat.ino,
      deviceId: stat.dev,
      modifiedAtMs: stat.mtimeMs
    },
    worktree: 'id:wt',
    relativePath: '.orca/drops/.photo.png.upload',
    expectedEnvironmentPairingRevision: 3
  }
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the upload handler never reads the store.
registerFilesystemMutationHandlers({} as never, ipc)
const upload = (id = environmentId) =>
  Promise.resolve(
    handlers.get('fs:uploadExternalFileToRuntime')!(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: upload handler reads only event.sender lifetime hooks.
      { sender: new EventEmitter() } as never,
      request(id)
    )
  )

beforeEach(() => {
  snapshots.clear()
  disconnected.clear()
  relayed.length = 0
  ownSocket.length = 0
  clearRelayedWslHostIdleMarksForTests()
  snapshots.set('windows', {
    verification: 'verified',
    status: { capabilities: [RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY] }
  })
})

describe('an upload to a WSL host relayed through a paired machine', () => {
  it('goes through the machine’s relay to the WSL host, and may wake it', async () => {
    await expect(upload()).resolves.toEqual({ byteLength: 9 })
    expect(relayed).toEqual([
      {
        method: 'files.writeBase64Chunk',
        params: expect.objectContaining({
          contentBase64: Buffer.from('png bytes').toString('base64'),
          relativePath: '.orca/drops/.photo.png.upload',
          append: false
        }),
        envelope: { executionHost: 'runtime:wsl%3AUbuntu', personAsked: true },
        // A person's upload to a host not listed idle: not passive, so the machine may wake it.
        send: expect.objectContaining({ idlePassive: false })
      }
    ])
    expect(ownSocket).toEqual([])
  })

  it('still wakes a host its machine listed idle: the upload is the person’s own act', async () => {
    noteRelayedWslHostsListed('windows', [
      {
        environmentId,
        pairedEnvironmentId: 'windows',
        pairedName: 'Windows',
        label: 'Ubuntu',
        distro: 'Ubuntu',
        relay: 'ready',
        idle: true
      }
    ])
    await expect(upload()).resolves.toEqual({ byteLength: 9 })
    expect(relayed).toEqual([
      expect.objectContaining({
        method: 'files.writeBase64Chunk',
        // Tagged wake, so the idle mark doesn't make it passive.
        send: expect.objectContaining({ idlePassive: false })
      })
    ])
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
    await expect(upload()).rejects.toThrow(/WSL host runs on/)
    expect(relayed).toEqual([])
    expect(ownSocket).toEqual([])
  })

  it('sweeps an abandoned temp file only as a call that never wakes the host', async () => {
    await sweepAbandonedRuntimeUploadTempPath('/data', request())
    expect(relayed.map(({ method }) => method)).toEqual(['files.delete', 'files.delete'])
    for (const call of relayed) {
      expect(call).toMatchObject({
        params: { relativePath: '.orca/drops/.photo.png.upload', recursive: false },
        envelope: { executionHost: 'runtime:wsl%3AUbuntu' },
        send: { idlePassive: true }
      })
    }
    expect(ownSocket).toEqual([])
  })
})

describe('an upload to a host this computer paired with itself', () => {
  const sent = () =>
    ownSocket.map((args) => ({
      selector: args[1],
      method: args[2],
      options: args[7] ?? {}
    }))

  it('goes on its own socket, and the person’s upload may wake an idle WSL host (#46567)', async () => {
    await expect(upload('windows')).resolves.toEqual({ byteLength: 9 })
    expect(sent()).toEqual([
      {
        selector: 'windows',
        method: 'files.writeBase64Chunk',
        options: expect.objectContaining({ wake: true, background: undefined })
      }
    ])
    expect(relayed).toEqual([])
  })

  it('sweeps an abandoned temp file only in the background', async () => {
    await sweepAbandonedRuntimeUploadTempPath('/data', request('windows'))
    expect(sent()).toEqual([
      expect.objectContaining({
        method: 'files.delete',
        options: expect.objectContaining({ background: true })
      }),
      expect.objectContaining({
        method: 'files.delete',
        options: expect.objectContaining({ background: true })
      })
    ])
    for (const { options } of sent()) {
      expect(options.wake).not.toBe(true)
    }
    expect(relayed).toEqual([])
  })
})
