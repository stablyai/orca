import { createServer, type Server } from 'node:net'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { useVouchingSocketOwnerHelper } from '../../browser/network/tunnels/darwin-socket-owner-helper.test-fixture'
import {
  readPairedServerSavedPortForwards,
  type PairedSavedPortForward,
  type PairedServerSavedPortForwards
} from '../../../shared/remote-runtime/host-catalog/paired-server-saved-port-forwards'
import type { RuntimeHostStatusSnapshot } from '../../../shared/remote-runtime/host-status/runtime-host-status'
import { NETWORK_PORT_FORWARD_RUNTIME_CAPABILITY } from '../../../shared/remote-runtime/protocol/workspace-ports-runtime-capabilities'
import { runtimeHostKeyFingerprint } from '../../ipc/runtime-environments/catalog/runtime-environment-host-key'
import {
  addPairedPortForward,
  closeAllPairedPortForwards,
  configurePairedPortForwards,
  ensurePairedPortForward,
  listPairedPortForwards
} from './paired-port-forwards'
import {
  restoreOrDropPairedPortForwards,
  restorePairedPortForwardsWhenVerified
} from './wsl-mirrored-forward-migration'

const HOST_KEY = 'server-key-a'
const FINGERPRINT = runtimeHostKeyFingerprint(HOST_KEY)

async function freePort(): Promise<number> {
  const server: Server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  await new Promise<void>((resolve) => server.close(() => resolve()))
  if (!address || typeof address === 'string') {
    throw new Error('no port')
  }
  return address.port
}

function configure(forwards: PairedSavedPortForward[], marker = false) {
  const saved = new Map<string, unknown>()
  if (forwards.length > 0 || marker) {
    const record: PairedServerSavedPortForwards = { hostKeyFingerprint: FINGERPRINT, forwards }
    saved.set('env-1', marker ? { ...record, mirroredLinkForwardsDropped: true } : record)
  }
  configurePairedPortForwards({
    resolveConnection: async () => ({
      endpoint: 'ws://127.0.0.1:9',
      hostPublicKeyB64: HOST_KEY,
      credential: { kind: 'token', deviceToken: 'device-token' }
    }),
    onChanged: () => {},
    saved: {
      all: () => Object.fromEntries(saved),
      set: (environmentId, next) => {
        if (next) {
          saved.set(environmentId, next)
        } else {
          saved.delete(environmentId)
        }
      }
    }
  })
  return {
    forwards: () => readPairedServerSavedPortForwards(saved.get('env-1'))?.forwards ?? [],
    record: () => readPairedServerSavedPortForwards(saved.get('env-1'))
  }
}

const listening = () => listPairedPortForwards('env-1').map((entry) => entry.localPort)

describe('mirrored WSL host forward migration', () => {
  let restoreOwnerHelper = async (): Promise<void> => {}
  beforeAll(async () => {
    restoreOwnerHelper = (await useVouchingSocketOwnerHelper()).restore
  })
  afterAll(() => restoreOwnerHelper())
  afterEach(async () => {
    await closeAllPairedPortForwards()
  })

  it("drops only a link's saved forwards, once, and leaves live, labeled and same-port ones", async () => {
    const [bug, labeled, samePort, manual, live] = await Promise.all(
      [0, 1, 2, 3, 4].map(() => freePort())
    )
    const bugShaped = { localPort: bug, remoteHost: 'localhost', remotePort: bug - 1 }
    const store = configure([
      bugShaped,
      { localPort: labeled, remoteHost: 'localhost', remotePort: labeled - 1, label: 'Docs' },
      { localPort: samePort, remoteHost: 'localhost', remotePort: samePort },
      { localPort: manual, remoteHost: 'localhost', remotePort: manual - 1, source: 'manual' },
      // Recorded as a link's, though outside the automatic ladder.
      { localPort: 9, remoteHost: 'localhost', remotePort: 3000, source: 'link' }
    ])
    // A person's forward open now, from the Ports dialog.
    await addPairedPortForward({
      environmentId: 'env-1',
      localPort: live,
      remoteHost: 'localhost',
      remotePort: 8080
    })
    const sharesLoopback = vi.fn(async () => true)

    await restoreOrDropPairedPortForwards('env-1', sharesLoopback)

    expect(store.forwards().map((forward) => forward.localPort)).toEqual([
      live,
      labeled,
      samePort,
      manual
    ])
    expect(listening().sort()).toEqual([live, labeled, samePort, manual].sort())
    expect(store.record()?.mirroredLinkForwardsDropped).toBe(true)

    // A later reconnect never re-runs it, even for a forward shaped like a link's.
    await closeAllPairedPortForwards()
    const again = configure([bugShaped], true)
    await restoreOrDropPairedPortForwards('env-1', sharesLoopback)
    expect(sharesLoopback).toHaveBeenCalledOnce()
    expect(again.forwards()).toEqual([bugShaped])
  })

  it('keeps every forward when the host is not mirrored or the check fails', async () => {
    const bug = await freePort()
    const bugShaped = { localPort: bug, remoteHost: 'localhost', remotePort: bug - 1 }
    for (const sharesLoopback of [
      async () => false,
      () => Promise.reject(new Error('store unavailable'))
    ]) {
      const store = configure([bugShaped])
      await restoreOrDropPairedPortForwards('env-1', sharesLoopback)
      expect(store.forwards()).toEqual([bugShaped])
      expect(store.record()?.mirroredLinkForwardsDropped).toBeUndefined()
      await closeAllPairedPortForwards()
    }
  })

  it('never checks the networking mode for a host with nothing saved', async () => {
    configure([])
    const sharesLoopback = vi.fn(async () => true)
    await restoreOrDropPairedPortForwards('env-1', sharesLoopback)
    expect(sharesLoopback).not.toHaveBeenCalled()
  })

  it("runs on a server's move to verified, before its forwards restore", async () => {
    const bug = await freePort()
    const store = configure([{ localPort: bug, remoteHost: 'localhost', remotePort: bug - 1 }])
    const snapshot: RuntimeHostStatusSnapshot = {
      environmentId: 'env-1',
      pairingRevision: 1,
      sequence: 1,
      checkedAt: 0,
      verification: 'verified',
      transport: 'ready',
      status: {
        runtimeId: 'runtime-1',
        rendererGraphEpoch: 0,
        graphStatus: 'ready',
        authoritativeWindowId: null,
        liveTabCount: 0,
        liveLeafCount: 0,
        capabilities: [NETWORK_PORT_FORWARD_RUNTIME_CAPABILITY]
      }
    }

    restorePairedPortForwardsWhenVerified(async () => true)(snapshot)

    await expect.poll(() => store.record()?.mirroredLinkForwardsDropped).toBe(true)
    expect(store.forwards()).toEqual([])
    expect(listening()).toEqual([])
  })

  it('records who made each saved forward, and reads an unknown source as unknown', async () => {
    const [linkPort, manualPort] = await Promise.all([freePort(), freePort()])
    const store = configure([])
    const { entry } = await ensurePairedPortForward({
      environmentId: 'env-1',
      remotePort: linkPort
    })
    await addPairedPortForward({
      environmentId: 'env-1',
      localPort: manualPort,
      remoteHost: 'localhost',
      remotePort: 8080
    })

    expect(store.forwards().map((forward) => [forward.localPort, forward.source])).toEqual([
      [entry.localPort, 'link'],
      [manualPort, 'manual']
    ])
    const future = readPairedServerSavedPortForwards({
      hostKeyFingerprint: FINGERPRINT,
      forwards: [{ localPort: 1, remoteHost: 'localhost', remotePort: 2, source: 'agent' }]
    })
    expect(future?.forwards).toEqual([{ localPort: 1, remoteHost: 'localhost', remotePort: 2 }])
  })
})
