import { createServer } from 'node:net'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { useVouchingSocketOwnerHelper } from '../../browser/network/tunnels/darwin-socket-owner-helper.test-fixture'
import { readPairedServerSavedPortForwards } from '../../../shared/remote-runtime/host-catalog/paired-server-saved-port-forwards'
import {
  addPairedPortForward,
  closeAllPairedPortForwards,
  ensurePairedPortForward
} from './paired-port-forwards'
import { FINGERPRINT, cleanup, configure, freePort } from './paired-port-forward-store.test-fixture'
import { restoreOrDropPairedPortForwards } from './wsl-mirrored-forward-migration'

describe('saved paired forward sources', () => {
  let restoreOwnerHelper = async (): Promise<void> => {}
  beforeAll(async () => {
    restoreOwnerHelper = (await useVouchingSocketOwnerHelper()).restore
  })
  afterAll(() => restoreOwnerHelper())
  afterEach(async () => {
    await closeAllPairedPortForwards()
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
