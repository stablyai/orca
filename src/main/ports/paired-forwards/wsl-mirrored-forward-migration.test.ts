import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { useVouchingSocketOwnerHelper } from '../../browser/network/tunnels/darwin-socket-owner-helper.test-fixture'
import { runtimeHostKeyFingerprint } from '../../ipc/runtime-environments/catalog/runtime-environment-host-key'
import { addPairedPortForward, closeAllPairedPortForwards } from './paired-port-forwards'
import {
  FINGERPRINT,
  cleanup,
  configure,
  deferred,
  freePort,
  listening
} from './paired-port-forward-store.test-fixture'
import { restoreOrDropPairedPortForwards } from './wsl-mirrored-forward-migration'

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
})
