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

function configure(forwards: PairedSavedPortForward[], marker = false, failWrites = 0) {
  let writesToFail = failWrites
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
        if (writesToFail-- > 0) {
          throw new Error('disk full')
        }
        if (next) {
          saved.set(environmentId, next)
        } else {
          saved.delete(environmentId)
        }
      }
    }
  })
  return {
    replace: (record: PairedServerSavedPortForwards) => saved.set('env-1', record),
    forwards: () => readPairedServerSavedPortForwards(saved.get('env-1'))?.forwards ?? [],
    record: () => readPairedServerSavedPortForwards(saved.get('env-1'))
  }
}

const cleanup = (sharesLoopback: () => Promise<boolean>) => ({
  sharesLoopback,
  hostKey: async () => FINGERPRINT
})

function deferred() {
  let resolve: (value: boolean) => void = () => {}
  const promise = new Promise<boolean>((done) => {
    resolve = done
  })
  return { promise, resolve }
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

    await restoreOrDropPairedPortForwards('env-1', cleanup(sharesLoopback))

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
    await restoreOrDropPairedPortForwards('env-1', cleanup(sharesLoopback))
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
      await restoreOrDropPairedPortForwards('env-1', cleanup(sharesLoopback))
      expect(store.forwards()).toEqual([bugShaped])
      expect(store.record()?.mirroredLinkForwardsDropped).toBeUndefined()
      await closeAllPairedPortForwards()
    }
  })

  it('marks a mirrored host with nothing saved, then skips the check until a link forward is saved', async () => {
    const store = configure([])
    const sharesLoopback = vi.fn(async () => true)
    await restoreOrDropPairedPortForwards('env-1', cleanup(sharesLoopback))
    expect(store.record()).toEqual({
      hostKeyFingerprint: FINGERPRINT,
      forwards: [],
      mirroredLinkForwardsDropped: true
    })

    // Marked, with only a forward the cleanup never drops saved: no mode check.
    const port = await freePort()
    const manual = { localPort: port, remoteHost: 'localhost', remotePort: port - 1 }
    configure([manual], true)
    await restoreOrDropPairedPortForwards('env-1', cleanup(sharesLoopback))
    expect(sharesLoopback).toHaveBeenCalledOnce()
  })

  // NAT made a link forward after an earlier mirrored pass; back in mirrored mode it only holds a port.
  it("drops a link's saved forward on every mirrored pass, and keeps an IPv6 loopback one", async () => {
    const [link, ipv6] = await Promise.all([freePort(), freePort()])
    const ipv6Link = {
      localPort: ipv6,
      remoteHost: '::1',
      remotePort: 4000,
      source: 'link' as const
    }
    const store = configure(
      [{ localPort: link, remoteHost: 'localhost', remotePort: 3000, source: 'link' }, ipv6Link],
      true
    )
    await restoreOrDropPairedPortForwards(
      'env-1',
      cleanup(async () => true)
    )
    expect(store.forwards()).toEqual([ipv6Link])
    expect(listening()).toEqual([ipv6])
  })

  it('drops an unsourced forward up to the top of the automatic ladder, not past it', async () => {
    const [topPort, pastPort] = await Promise.all([freePort(), freePort()])
    const top = { localPort: topPort, remoteHost: 'localhost', remotePort: topPort - 19 }
    const past = { localPort: pastPort, remoteHost: 'localhost', remotePort: pastPort - 20 }
    const store = configure([top, past])
    await restoreOrDropPairedPortForwards(
      'env-1',
      cleanup(async () => true)
    )
    expect(store.forwards()).toEqual([past])
  })

  it('still restores when saving the cleanup fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const samePort = await freePort()
    const store = configure(
      [{ localPort: samePort, remoteHost: 'localhost', remotePort: samePort }],
      false,
      1
    )
    await restoreOrDropPairedPortForwards(
      'env-1',
      cleanup(async () => true)
    )
    expect(listening()).toEqual([samePort])
    expect(store.record()?.mirroredLinkForwardsDropped).toBeUndefined()
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })

  it('waits for the mode check before restoring, and keeps a forward saved meanwhile', async () => {
    const [bug, added] = await Promise.all([freePort(), freePort()])
    const store = configure([{ localPort: bug, remoteHost: 'localhost', remotePort: bug - 1 }])
    const check = deferred()

    const pass = restoreOrDropPairedPortForwards(
      'env-1',
      cleanup(() => check.promise)
    )
    await addPairedPortForward({
      environmentId: 'env-1',
      localPort: added,
      remoteHost: 'localhost',
      remotePort: 8080
    })
    check.resolve(true)
    await pass

    expect(store.forwards().map((forward) => forward.localPort)).toEqual([added])
    expect(listening()).toEqual([added])
  })

  it('leaves a record the server was paired anew under during the check', async () => {
    const bug = await freePort()
    const bugShaped = { localPort: bug, remoteHost: 'localhost', remotePort: bug - 1 }
    const store = configure([])
    store.replace({
      hostKeyFingerprint: runtimeHostKeyFingerprint('server-key-old'),
      forwards: [bugShaped]
    })
    const check = deferred()

    const pass = restoreOrDropPairedPortForwards(
      'env-1',
      cleanup(() => check.promise)
    )
    store.replace({ hostKeyFingerprint: FINGERPRINT, forwards: [bugShaped] })
    check.resolve(true)
    await pass

    expect(store.record()).toEqual({ hostKeyFingerprint: FINGERPRINT, forwards: [bugShaped] })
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

    restorePairedPortForwardsWhenVerified(cleanup(async () => true))(snapshot)

    await expect.poll(() => store.record()?.mirroredLinkForwardsDropped).toBe(true)
    expect(store.forwards()).toEqual([])
    expect(listening()).toEqual([])
  })

  it("keeps a saved forward's source when restore moves it to another port", async () => {
    const taken = createServer()
    await new Promise<void>((resolve) => taken.listen(0, '127.0.0.1', resolve))
    const address = taken.address()
    const port = typeof address === 'object' && address ? address.port : 0
    const store = configure([
      { localPort: port, remoteHost: 'localhost', remotePort: port, source: 'manual' }
    ])
    try {
      await restoreOrDropPairedPortForwards(
        'env-1',
        cleanup(async () => false)
      )
    } finally {
      await new Promise<void>((resolve) => taken.close(() => resolve()))
    }
    const [moved] = store.forwards()
    expect(moved.localPort).not.toBe(port)
    expect(moved).toMatchObject({ remotePort: port, source: 'manual' })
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
