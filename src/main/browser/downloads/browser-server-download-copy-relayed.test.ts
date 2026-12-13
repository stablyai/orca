// "Save to this computer" for a download on a page streamed from a WSL host reached through a
// paired machine failed with "Unknown environment: relayed-wsl:…". The copy now streams over that
// machine's relay, naming the host, and is checked on the machine's pairing.
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY } from '../../../shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { toRelayedWslHostEnvironmentId } from '../../../shared/remote-runtime/relay/relayed-wsl-host-id'

const { downloads, snapshots, relayed, ownSocket } = vi.hoisted(() => ({
  downloads: { path: '' },
  snapshots: new Map<string, unknown>(),
  relayed: new Array<{ method: string; envelope: unknown; send: { idlePassive?: boolean } }>(),
  ownSocket: new Array<string>()
}))

vi.mock('electron', () => ({ app: { getPath: () => downloads.path } }))
vi.mock(
  '../../ipc/runtime-environments/connections/runtime-environment-request-connections',
  () => ({
    getRuntimeEnvironmentStatusSnapshot: (id: string) => snapshots.get(id) ?? null
  })
)
vi.mock('../../ipc/runtime-environments/connections/runtime-environment-relay-link', () => ({
  clearRelayDialHolds: () => {}
}))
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
      return { id: 'r', ok: true, result: {}, _meta: { runtimeId: 'wsl-runtime' } }
    }
  })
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
vi.mock('../../ipc/runtime-environments/requests/runtime-environment-transport-routing', () => ({
  callRuntimeEnvironment: vi.fn(async (_root: string, _id: string, method: string) => {
    ownSocket.push(method)
    return { id: 'r', ok: false, error: { code: 'wrong_host', message: 'own socket' } }
  }),
  subscribeRuntimeEnvironment: vi.fn()
}))

import { BROWSER_DOWNLOAD_COPY_FRAME_KIND } from '../../../shared/browser/downloads/browser-download-copy-stream'
import { advanceRuntimeEnvironmentTransportGeneration } from '../../ipc/runtime-environments/connections/runtime-environment-transport-generation'
import { subscribeRuntimeEnvironment } from '../../ipc/runtime-environments/requests/runtime-environment-transport-routing'
import { copyBrowserServerDownloadHere } from './browser-server-download-copy'

const fs = await vi.importActual<typeof FsPromises>('node:fs/promises')
const environmentId = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: 'windows',
  hostEnvironmentId: 'wsl:Ubuntu'
})
type Callbacks = Parameters<typeof subscribeRuntimeEnvironment>[5]
const response = (result: unknown) => ({
  type: 'response' as const,
  response: { id: 's', ok: true as const, result, _meta: { runtimeId: 'wsl-runtime' } }
})

/** The host streams `content` unless `hold`, which leaves the stream open after its start. */
function hostSends(content: string, hold = false) {
  vi.mocked(subscribeRuntimeEnvironment).mockImplementation(async (...args) => {
    const callbacks: Callbacks = args[5]
    setTimeout(() => {
      const bytes = Buffer.from(content)
      callbacks.onEvent(response({ type: 'start', size: bytes.byteLength }))
      if (hold) {
        return
      }
      callbacks.onEvent({
        type: 'binary',
        bytes: Uint8Array.from([BROWSER_DOWNLOAD_COPY_FRAME_KIND, ...bytes])
      })
      callbacks.onEvent(response({ type: 'end' }))
    }, 0)
    return { requestId: 's', close: () => callbacks.onClose?.(), sendBinary: () => true }
  })
}

const copy = (copyId: string, expectedEnvironmentPairingRevision?: number) =>
  copyBrowserServerDownloadHere(
    { environmentId, copyId, filename: 'report.pdf', expectedEnvironmentPairingRevision },
    new AbortController().signal
  )

beforeEach(async () => {
  downloads.path = await fs.mkdtemp(path.join(tmpdir(), 'relayed-download-copy-'))
  relayed.length = 0
  ownSocket.length = 0
  snapshots.set('windows', {
    verification: 'verified',
    status: { capabilities: [RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY] }
  })
})
afterEach(async () => {
  vi.mocked(subscribeRuntimeEnvironment).mockReset()
  await fs.rm(downloads.path, { recursive: true, force: true })
})

it('streams the file over the paired machine’s relay to the WSL host, as the person’s act', async () => {
  hostSends('copied')
  const result = await copy('copy-1', 3)
  if (result.canceled) {
    throw new Error('Expected the copy to finish')
  }
  expect(await fs.readFile(result.destinationPath, 'utf8')).toBe('copied')
  const [, selector, method, , , , , , preparation, executionHost] = vi.mocked(
    subscribeRuntimeEnvironment
  ).mock.calls[0]
  expect({ selector, method, preparation, executionHost }).toEqual({
    selector: 'windows',
    method: 'browser.downloadCopyStream',
    preparation: { wake: true },
    executionHost: 'runtime:wsl%3AUbuntu'
  })
  expect(ownSocket).toEqual([])
})

it('refuses before streaming when the paired machine was re-paired since the offer', async () => {
  hostSends('copied')
  await expect(copy('copy-2', 2)).rejects.toThrow()
  expect(subscribeRuntimeEnvironment).not.toHaveBeenCalled()
})

it('stops when the paired machine’s connection is retired, and frees the host’s copy quietly', async () => {
  hostSends('copied', true)
  const result = copy('copy-3', 3)
  await vi.waitFor(() => expect(subscribeRuntimeEnvironment).toHaveBeenCalled())
  advanceRuntimeEnvironmentTransportGeneration('windows')
  await expect(result).rejects.toThrow('The connection to the server changed. Download it again.')
  await vi.waitFor(() =>
    expect(relayed).toEqual([
      {
        method: 'browser.releaseDownloadCopy',
        envelope: { executionHost: 'runtime:wsl%3AUbuntu' },
        // Nobody asked for the release: it must never wake the host.
        send: expect.objectContaining({ idlePassive: true })
      }
    ])
  )
  expect(ownSocket).toEqual([])
})
