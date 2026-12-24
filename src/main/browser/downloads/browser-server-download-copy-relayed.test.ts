// "Save to this computer" for a download on a page of a WSL host reached through a paired machine
// failed with "Unknown environment: relayed-wsl:…". The machine renders that page, so its process
// holds the copy offer, not the host. The copy and its release now go to the machine itself.
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BROWSER_DOWNLOAD_COPY_FRAME_KIND } from '../../../shared/browser/downloads/browser-download-copy-stream'
import { toRelayedWslHostEnvironmentId } from '../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import type * as Routing from '../../ipc/runtime-environments/requests/runtime-environment-transport-routing'

type Sink = {
  onResponse: (response: unknown) => void
  onBinary: (bytes: Uint8Array) => void
}
const { downloads, offers, machineStreams, hostStreams, released } = vi.hoisted(() => ({
  downloads: { path: '' },
  // The copy offers the paired machine's process made for its own rendered pages.
  offers: new Map<string, string>(),
  machineStreams: new Array<{ endpoint: string; copyId: string; idlePassive?: boolean }>(),
  hostStreams: new Array<string>(),
  released: new Array<{ environmentId: string; envelope: unknown; options: unknown }>()
}))
/** An offer whose stream starts and then stays open. */
const HOLD = 'held-open'

vi.mock('electron', () => ({ app: { getPath: () => downloads.path } }))
vi.mock('../../../shared/remote-runtime/host-store/runtime-environment-usage-record', () => ({
  recordRuntimeEnvironmentUsage: () => {}
}))
vi.mock('../../../shared/remote-runtime/host-store/runtime-environment-store', async (actual) => ({
  ...(await actual<object>()),
  markEnvironmentUsed: () => {},
  resolveEnvironment: async (_path: string, id: string) => {
    if (id !== 'windows') {
      throw new Error(`Unknown environment: ${id}`)
    }
    return { id, name: 'Windows', pairingRevision: 3, createdAt: 1, runtimeId: 'windows-runtime' }
  }
}))
vi.mock('../../../shared/remote-runtime/host-catalog/runtime-environments', async (actual) => ({
  ...(await actual<object>()),
  getPreferredPairedRuntimeConnection: (environment: { id: string }) => ({
    endpoint: `ws://${environment.id}`
  })
}))
vi.mock('../../ipc/runtime-environments/connections/runtime-environment-relay-host-link', () => ({
  openRelayHostLink: () => {}
}))
// The paired machine's own socket: it streams a copy only for an offer its process holds.
vi.mock('../../../shared/remote-runtime/requests/remote-runtime-subscription-transport', () => ({
  subscribeRemoteRuntimeTransport: async (
    connection: { endpoint: string },
    method: string,
    params: { copyId: string },
    _timeoutMs: number,
    callbacks: Sink,
    options?: { idlePassive?: boolean }
  ) => {
    machineStreams.push({
      endpoint: connection.endpoint,
      copyId: params.copyId,
      idlePassive: options?.idlePassive
    })
    const content = method === 'browser.downloadCopyStream' ? offers.get(params.copyId) : undefined
    setTimeout(() => {
      if (content === undefined) {
        callbacks.onResponse({
          id: 's',
          ok: false,
          error: { code: 'not_found', message: 'This download is no longer available to copy' }
        })
        return
      }
      const meta = { runtimeId: 'windows-runtime' }
      const bytes = Buffer.from(content)
      callbacks.onResponse({
        id: 's',
        ok: true,
        result: { type: 'start', size: bytes.byteLength },
        _meta: meta
      })
      if (content === HOLD) {
        return
      }
      callbacks.onBinary(Uint8Array.from([BROWSER_DOWNLOAD_COPY_FRAME_KIND, ...bytes]))
      callbacks.onResponse({ id: 's', ok: true, result: { type: 'end' }, _meta: meta })
    }, 0)
    return { requestId: 's', close: () => {}, sendBinary: () => true }
  }
}))
// The WSL host, over the machine's relay: it holds no offer for a page the machine renders.
vi.mock('../../ipc/runtime-environments/relayed-wsl/relayed-wsl-host-calls', async (actual) => ({
  ...(await actual<object>()),
  subscribeRelayedWslHost: async (_connection: unknown, _id: string, executionHost: string) => {
    hostStreams.push(executionHost)
    throw new Error('This download is no longer available to copy')
  }
}))
vi.mock(
  '../../ipc/runtime-environments/requests/runtime-environment-transport-routing',
  async (actual) => {
    const real = await actual<typeof Routing>()
    return {
      ...real,
      // Recorded, then run for real: the stream goes through the actual routing.
      subscribeRuntimeEnvironment: vi.fn(real.subscribeRuntimeEnvironment),
      // The release is checked by what it asks for; the stream above runs the real routing.
      callRuntimeEnvironment: vi.fn(
        async (
          _root: string,
          environmentId: string,
          method: string,
          _params: unknown,
          _timeoutMs: number,
          _revision: number | undefined,
          envelope: unknown,
          options: unknown
        ) => {
          if (method === 'browser.releaseDownloadCopy') {
            released.push({ environmentId, envelope, options })
          }
          return { id: 'r', ok: true, result: {} }
        }
      )
    }
  }
)

const { copyBrowserServerDownloadHere } = await import('./browser-server-download-copy')
const { advanceRuntimeEnvironmentTransportGeneration } =
  await import('../../ipc/runtime-environments/connections/runtime-environment-transport-generation')
const { subscribeRuntimeEnvironment } =
  await import('../../ipc/runtime-environments/requests/runtime-environment-transport-routing')

const fs = await vi.importActual<typeof FsPromises>('node:fs/promises')
const relayedId = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: 'windows',
  hostEnvironmentId: 'wsl:Ubuntu'
})
const copy = (environmentId: string, copyId: string, expectedEnvironmentPairingRevision = 3) =>
  copyBrowserServerDownloadHere(
    { environmentId, copyId, filename: 'report.pdf', expectedEnvironmentPairingRevision },
    new AbortController().signal
  )

beforeEach(async () => {
  downloads.path = await fs.mkdtemp(path.join(tmpdir(), 'relayed-download-copy-'))
  offers.clear()
  machineStreams.length = 0
  hostStreams.length = 0
  released.length = 0
  vi.mocked(subscribeRuntimeEnvironment).mockClear()
})
afterEach(async () => {
  await fs.rm(downloads.path, { recursive: true, force: true })
})

it('claims the copy from the paired machine that holds the offer, never from the WSL host', async () => {
  // A real offer: the machine saved the download itself (a host without the file channel) and
  // sent this id on its own screencast of the page.
  offers.set('offer-1', 'copied')
  const result = await copy(relayedId, 'offer-1')
  if (result.canceled) {
    throw new Error('Expected the copy to finish')
  }
  expect(await fs.readFile(result.destinationPath, 'utf8')).toBe('copied')
  expect(machineStreams).toEqual([
    // Not a wake: the machine answers it itself, and the host is never asked.
    { endpoint: 'ws://windows', copyId: 'offer-1', idlePassive: undefined }
  ])
  expect(hostStreams).toEqual([])
  expect(released).toEqual([])
})

it('frees an unfinished copy on the machine directly, tagged background', async () => {
  await expect(copy(relayedId, 'gone')).rejects.toThrow(/no longer available/)
  expect(hostStreams).toEqual([])
  await vi.waitFor(() =>
    expect(released).toEqual([
      // Nobody asked for the release: it must never wake anything.
      { environmentId: 'windows', envelope: undefined, options: { background: true } }
    ])
  )
})

it('refuses before claiming when the paired machine was re-paired since the offer', async () => {
  offers.set('offer-2', 'copied')
  await expect(copy(relayedId, 'offer-2', 2)).rejects.toThrow()
  expect(machineStreams).toEqual([])
  expect(hostStreams).toEqual([])
})

it.each([
  ['a relayed WSL host', relayedId],
  ['a paired server', 'windows']
])('asks no host to wake for the copy of %s', async (_case, environmentId) => {
  offers.set('offer-3', 'copied')
  await expect(copy(environmentId, 'offer-3')).resolves.toMatchObject({ canceled: false })
  const [, selector, , , , , , , preparation, executionHost] = vi.mocked(
    subscribeRuntimeEnvironment
  ).mock.calls[0]
  expect({ selector, preparation, executionHost }).toEqual({
    selector: 'windows',
    preparation: undefined,
    executionHost: undefined
  })
})

it('stops when the paired machine’s connection is retired', async () => {
  offers.set('offer-4', HOLD)
  const result = copy(relayedId, 'offer-4')
  await vi.waitFor(() => expect(machineStreams).toHaveLength(1))
  advanceRuntimeEnvironmentTransportGeneration('windows')
  await expect(result).rejects.toThrow('The connection to the server changed. Download it again.')
})
