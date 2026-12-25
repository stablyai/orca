// Pasting an image into a terminal on a WSL host relayed through a paired Windows machine failed
// with "Unknown environment: relayed-wsl:…". Only that machine's relay reaches the host, naming it
// in `executionHost`; the machine's own socket would save the image on Windows.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY } from '../../../shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { toRelayedWslHostEnvironmentId } from '../../../shared/remote-runtime/relay/relayed-wsl-host-id'

const { snapshots, disconnected, relayed, direct, failCommit, answer } = vi.hoisted(() => {
  const failCommit = { next: false }
  return {
    snapshots: new Map<string, unknown>(),
    disconnected: new Set<string>(),
    relayed: new Array<{ method: string; envelope: unknown; send: { idlePassive?: boolean } }>(),
    direct: new Array<{
      selector: string
      method: string
      options?: { wake?: boolean; background?: boolean }
    }>(),
    failCommit,
    answer: (method: string) => {
      const meta = { runtimeId: 'wsl-runtime' }
      if (method === 'clipboard.commitImageUpload' && failCommit.next) {
        return { id: 'r', ok: false, error: { code: 'io', message: 'disk full' }, _meta: meta }
      }
      const result =
        method === 'clipboard.startImageUpload'
          ? { uploadId: 'u1' }
          : method === 'clipboard.commitImageUpload'
            ? '/tmp/orca-paste.png'
            : {}
      return { id: 'r', ok: true, result, _meta: meta }
    }
  }
})

vi.mock(
  '../../ipc/runtime-environments/connections/runtime-environment-request-connections',
  () => ({
    getRuntimeEnvironmentStatusSnapshot: (id: string) => snapshots.get(id) ?? null
  })
)
vi.mock('../../ipc/runtime-environments/connections/runtime-environment-relay-link', () => ({
  clearRelayDialHolds: () => {}
}))
vi.mock(
  '../../ipc/runtime-environments/connectivity/runtime-environment-manual-disconnect',
  async (actual) => ({
    ...(await actual<object>()),
    isRuntimeEnvironmentManuallyDisconnected: (id: string) => disconnected.has(id)
  })
)
vi.mock('../../ipc/runtime-environments/relayed-wsl/relayed-wsl-host-connection', () => ({
  relayedWslHostConnection: () => ({
    request: async (
      method: string,
      _params: unknown,
      _timeoutMs: number,
      envelope: unknown,
      _signal: unknown,
      send: { idlePassive?: boolean }
    ) => {
      relayed.push({ method, envelope, send })
      return answer(method)
    }
  })
}))
// The machine's own socket: a relayed host's paste must never land here.
vi.mock('../../ipc/runtime-environments/requests/runtime-environment-transport-routing', () => ({
  callRuntimeEnvironment: async (
    _path: string,
    selector: string,
    method: string,
    ...rest: [unknown, unknown, unknown, unknown, { wake?: boolean; background?: boolean }?]
  ) => {
    direct.push({ selector, method, options: rest[4] })
    return answer(method)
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

const { saveClipboardImageBufferInRuntime } = await import('./clipboard-runtime-image-upload')
const { noteRelayedWslHostsListed, clearRelayedWslHostIdleMarksForTests } =
  await import('../../ipc/runtime-environments/relayed-wsl/relayed-wsl-host-idle-marks')

const environmentId = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: 'windows',
  hostEnvironmentId: 'wsl:Ubuntu'
})
const paste = (id = environmentId) =>
  saveClipboardImageBufferInRuntime('/data', id, Buffer.from('png bytes'))

beforeEach(() => {
  snapshots.clear()
  disconnected.clear()
  relayed.length = 0
  direct.length = 0
  failCommit.next = false
  snapshots.set('windows', {
    verification: 'verified',
    status: { capabilities: [RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY] }
  })
})

afterEach(clearRelayedWslHostIdleMarksForTests)

describe('an image pasted into a terminal on a WSL host relayed through a paired machine', () => {
  it('goes through the machine’s relay to the WSL host, and may wake it', async () => {
    noteRelayedWslHostsListed('windows', [
      {
        environmentId,
        pairedEnvironmentId: 'windows',
        pairedName: 'Windows',
        label: 'Ubuntu',
        distro: 'Ubuntu',
        relay: 'unavailable',
        idle: true
      }
    ])
    await expect(paste()).resolves.toBe('/tmp/orca-paste.png')
    expect(relayed.map(({ method }) => method)).toEqual([
      'clipboard.startImageUpload',
      'clipboard.appendImageUploadChunk',
      'clipboard.commitImageUpload'
    ])
    const executionHost = 'runtime:wsl%3AUbuntu'
    // The first call asks for the person; the rest follow on the host it reached.
    expect(relayed.map(({ envelope }) => envelope)).toEqual([
      { executionHost, personAsked: true },
      { executionHost },
      { executionHost }
    ])
    for (const call of relayed) {
      // A person's paste: the machine may wake a host it stopped idle.
      expect(call.send.idlePassive).not.toBe(true)
    }
    expect(direct).toEqual([])
  })

  it('aborts a failed upload only as a call that never wakes the host', async () => {
    failCommit.next = true
    await expect(paste()).rejects.toThrow('disk full')
    expect(relayed.at(-1)).toMatchObject({
      method: 'clipboard.abortImageUpload',
      envelope: { executionHost: 'runtime:wsl%3AUbuntu' },
      send: { idlePassive: true }
    })
    expect(direct).toEqual([])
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
    await expect(paste()).rejects.toThrow(/WSL host runs on/)
    expect(relayed).toEqual([])
    expect(direct).toEqual([])
  })
})

it('pastes into a host this computer paired with itself as before, and aborts in the background', async () => {
  failCommit.next = true
  await expect(paste('windows')).rejects.toThrow('disk full')
  expect(direct.map(({ selector, method, options }) => [selector, method, options])).toEqual([
    ['windows', 'clipboard.startImageUpload', { wake: true, personAsked: true }],
    ['windows', 'clipboard.appendImageUploadChunk', { wake: true }],
    ['windows', 'clipboard.commitImageUpload', { wake: true }],
    ['windows', 'clipboard.abortImageUpload', { background: true }]
  ])
  expect(relayed).toEqual([])
})
