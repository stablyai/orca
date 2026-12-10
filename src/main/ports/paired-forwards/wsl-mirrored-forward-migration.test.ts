import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { useVouchingSocketOwnerHelper } from '../../browser/network/tunnels/darwin-socket-owner-helper.test-fixture'
import type { RuntimeHostStatusSnapshot } from '../../../shared/remote-runtime/host-status/runtime-host-status'
import { NETWORK_PORT_FORWARD_RUNTIME_CAPABILITY } from '../../../shared/remote-runtime/protocol/workspace-ports-runtime-capabilities'
import { runtimeHostKeyFingerprint } from '../../ipc/runtime-environments/catalog/runtime-environment-host-key'
import {
  addPairedPortForward,
  closeAllPairedPortForwards,
  ensurePairedPortForward,
  removePairedPortForward
} from './paired-port-forwards'
import {
  FINGERPRINT,
  cleanup,
  configure,
  deferred,
  freePort,
  listening
} from './paired-port-forward-store.test-fixture'
import {
  restoreOrDropPairedPortForwards,
  restorePairedPortForwardsWhenVerified
} from './wsl-mirrored-forward-migration'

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
  it("drops a link's saved forward on every mirrored pass", async () => {
    const link = await freePort()
    const store = configure(
      [{ localPort: link, remoteHost: 'localhost', remotePort: 3000, source: 'link' }],
      true
    )
    await restoreOrDropPairedPortForwards(
      'env-1',
      cleanup(async () => true)
    )
    expect(store.forwards()).toEqual([])
    expect(listening()).toEqual([])
  })

  // Saving after a forward closes or another opens must not strip a live link forward's source.
  it('keeps a live link forward sourced, so the first pass after a restart drops it', async () => {
    const [first, second, manual] = await Promise.all([freePort(), freePort(), freePort()])
    const store = configure([])
    const links = [
      await ensurePairedPortForward({ environmentId: 'env-1', remotePort: first }),
      await ensurePairedPortForward({ environmentId: 'env-1', remotePort: second })
    ]
    await restoreOrDropPairedPortForwards(
      'env-1',
      cleanup(async () => true)
    )

    await removePairedPortForward(links[0].entry.id)
    await addPairedPortForward({
      environmentId: 'env-1',
      localPort: manual,
      remoteHost: 'localhost',
      remotePort: 8080
    })
    expect(store.forwards().map((forward) => forward.source)).toEqual(['link', 'manual'])

    // Restart: nothing listens, so the link forward goes and the manual one restores.
    await closeAllPairedPortForwards()
    await restoreOrDropPairedPortForwards(
      'env-1',
      cleanup(async () => true)
    )
    expect(store.forwards().map((forward) => forward.localPort)).toEqual([manual])
    expect(listening()).toEqual([manual])
  })

  it('retries the shape rule for a legacy forward that was live at the first mirrored pass', async () => {
    const port = await freePort()
    const nextPort = { localPort: port, remoteHost: 'localhost', remotePort: port - 1 }
    const store = configure([nextPort])
    // A NAT pass restores it, so it listens through the first mirrored pass.
    await restoreOrDropPairedPortForwards(
      'env-1',
      cleanup(async () => false)
    )
    await restoreOrDropPairedPortForwards(
      'env-1',
      cleanup(async () => true)
    )
    expect(store.forwards()).toEqual([nextPort])
    expect(store.record()?.mirroredLinkForwardsDropped).toBeUndefined()

    await closeAllPairedPortForwards()
    await restoreOrDropPairedPortForwards(
      'env-1',
      cleanup(async () => true)
    )
    expect(store.forwards()).toEqual([])
    expect(store.record()?.mirroredLinkForwardsDropped).toBe(true)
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

  it('leaves a record saved for another pairing while the host key is read', async () => {
    const port = await freePort()
    const samePort = { localPort: port, remoteHost: 'localhost', remotePort: port }
    const store = configure([])
    const release = deferred()
    let hostKeyAsked = false

    const pass = restoreOrDropPairedPortForwards('env-1', {
      sharesLoopback: async () => true,
      // The key it read belongs to a pairing replaced while it was read.
      hostKey: async () => {
        hostKeyAsked = true
        await release.promise
        return 'stale-pairing'
      }
    })
    await vi.waitFor(() => expect(hostKeyAsked).toBe(true))
    store.replace({ hostKeyFingerprint: FINGERPRINT, forwards: [samePort] })
    release.resolve(true)
    await pass

    expect(store.record()).toEqual({ hostKeyFingerprint: FINGERPRINT, forwards: [samePort] })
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
})
